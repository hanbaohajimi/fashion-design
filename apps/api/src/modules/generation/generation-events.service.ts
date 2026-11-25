import { GENERATION_QUEUE_NAME, type GenerationTaskEvent } from "@fashion/shared";
import { Inject, Injectable, Optional, type MessageEvent, type OnModuleDestroy } from "@nestjs/common";
import { QueueEvents } from "bullmq";
import {
  EMPTY, Observable, Subject, concatMap, defer, finalize, merge, of, startWith,
  takeUntil, takeWhile, timer,
} from "rxjs";
import { queueConnection } from "../../queue-producer-connection";

export const GENERATION_EVENTS_QUEUE_NAME = Symbol("GENERATION_EVENTS_QUEUE_NAME");
const HEARTBEAT_MS = 15_000;

function generationMessage(event: GenerationTaskEvent): MessageEvent {
  return { data: event, type: "generation" };
}

function isTerminal(status: GenerationTaskEvent["status"]): boolean {
  return status !== "queued" && status !== "running";
}

@Injectable()
export class GenerationEventsService implements OnModuleDestroy {
  private readonly wakeups = new Map<string, Subject<void>>();
  private readonly shutdown = new Subject<void>();
  private queueEvents?: QueueEvents;

  constructor(
    @Optional() @Inject(GENERATION_EVENTS_QUEUE_NAME)
    private readonly queueName: string = GENERATION_QUEUE_NAME,
  ) {}

  stream(
    initial: GenerationTaskEvent,
    readCurrent: () => Promise<GenerationTaskEvent>,
  ): Observable<MessageEvent> {
    if (isTerminal(initial.status)) return of(generationMessage(initial));

    return defer(() => {
      const wakeup = this.wakeups.get(initial.taskId) ?? new Subject<void>();
      this.wakeups.set(initial.taskId, wakeup);
      this.listenToQueue();
      let status = initial.status;
      // Redis only wakes the stream. The initial check closes the subscription
      // race, and heartbeats recover terminal changes made while Redis is offline.
      return merge(wakeup, timer(0, HEARTBEAT_MS)).pipe(
        concatMap((tick) => readCurrent().then((event) => ({ event, tick }))),
        concatMap(({ event, tick }) => {
          if (event.status !== status) {
            status = event.status;
            return of(generationMessage(event));
          }
          return typeof tick === "number" && tick > 0
            ? of<MessageEvent>({ type: "heartbeat", data: { timestamp: new Date().toISOString() } })
            : EMPTY;
        }),
        takeWhile(() => !isTerminal(status), true),
        startWith(generationMessage(initial)),
        takeUntil(this.shutdown),
        finalize(() => { if (!wakeup.observed) this.wakeups.delete(initial.taskId); }),
      );
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.shutdown.next();
    this.shutdown.complete();
    await this.queueEvents?.close();
  }

  private listenToQueue(): void {
    if (this.queueEvents) return;
    // This optional listener only reads the event stream. Its lifecycle must
    // remain independent of the initial Redis handshake, including on shutdown.
    this.queueEvents = new QueueEvents(this.queueName, {
      connection: queueConnection(),
      skipWaitingForReady: true,
      skipVersionCheck: true,
    });
    const wake = ({ jobId }: { jobId: string }) => this.wakeups.get(jobId)?.next();
    this.queueEvents.on("progress", wake);
    this.queueEvents.on("completed", wake);
    this.queueEvents.on("failed", wake);
  }
}
