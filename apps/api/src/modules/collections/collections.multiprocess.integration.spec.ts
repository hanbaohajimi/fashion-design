import "reflect-metadata";

import { DesignAssetOperation, prisma } from "@fashion/db";
import { createServer, type Server } from "node:http";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

type CollectionResponse = {
  readonly id: string;
  readonly dna: {
    readonly extractionRetryable: boolean;
    readonly extractionStatus: string;
    readonly updatedAt: string;
  };
};

type ChildReady = { readonly type: "ready"; readonly pid: number; readonly port: number };
type ModelCall = { readonly instance: string };

const enabled = process.env.COLLECTION_MULTIPROCESS_INTEGRATION === "1";
const fixture = resolve(__dirname, "../../../test/fixtures/collection-extraction-instance.ts");

describe.skipIf(!enabled)("系列 DNA 跨进程提取契约", () => {
  let modelServer: Server | undefined;
  afterAll(async () => {
    await new Promise<void>((resolveClose) => {
      if (!modelServer) { resolveClose(); return; }
      modelServer.close(() => resolveClose());
    });
    await prisma.$disconnect();
  });

  it("同一 Hero 只发出一次，持有者崩溃后不自动重发，过期后显式重试继续", async () => {
    const suffix = randomUUID();
    const authToken = `collection-fixture-${suffix}`;
    const authUserId = `auth-${suffix}`;
    const email = `collection-multiprocess-${suffix}@example.com`;
    const fixtureUser = await prisma.user.create({ data: { authId: authUserId, email } });
    const workspace = await prisma.workspace.create({ data: { name: `跨进程验收 ${suffix}`, ownerId: fixtureUser.id } });
    const project = await prisma.project.create({ data: { name: `跨进程项目 ${suffix}`, wsId: workspace.id } });
    const heroOne = randomUUID();
    const heroTwo = randomUUID();
    await prisma.designAsset.createMany({
      data: [heroOne, heroTwo].map((id) => ({
        id,
        operation: DesignAssetOperation.GENERATED,
        projectId: project.id,
        rootAssetId: id,
        url: `https://cdn.test/${id}.png`,
      })),
    });

    const calls: ModelCall[] = [];
    let holdNext = false;
    let releaseHeld: (() => void) | undefined;
    modelServer = createServer(async (request, response) => {
      if (request.method !== "POST" || request.url !== "/messages") {
        response.writeHead(404).end();
        return;
      }
      await consume(request);
      calls.push({ instance: request.headers["x-fixture-instance"]?.toString() ?? "" });
      if (holdNext) {
        holdNext = false;
        await new Promise<void>((resolveHeld) => { releaseHeld = resolveHeld; });
      }
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(modelResult()));
    });
    await listen(modelServer);
    const modelUrl = `http://127.0.0.1:${(modelServer.address() as { port: number }).port}`;

    const owner = await startChild("owner", modelUrl, authToken, authUserId, email);
    const follower = await startChild("follower", modelUrl, authToken, authUserId, email);
    expect(owner.pid).not.toBe(follower.pid);
    expect(owner.pid).not.toBe(process.pid);
    expect(follower.pid).not.toBe(process.pid);
    const owned = new Set([owner.child, follower.child]);
    try {
      holdNext = true;
      const creating = create(owner, authToken, {
        heroAssetId: heroOne,
        projectId: project.id,
        deferExtraction: true,
      });
      const started = await creating;
      expect(started.status, `${JSON.stringify(started.body)} ${owner.stderr()}`).toBe(201);
      await waitFor(() => calls.length === 1);
      const joined = await create(follower, authToken, {
        heroAssetId: heroOne,
        projectId: project.id,
        deferExtraction: true,
      });
      expect(joined.body.dna.extractionStatus).toBe("running");
      expect(joined.body.id).toBe(started.body.id);
      expect(calls).toHaveLength(1);
      releaseHeld?.();
      releaseHeld = undefined;
      await waitFor(async () => {
        const latest = (await get(follower, authToken, joined.body.id)).body;
        if (latest.dna.extractionStatus === "failed") throw new Error(`首次跨进程提取失败 ${JSON.stringify(latest)}`);
        return latest.dna.extractionStatus === "ready";
      }, () => `owner stderr=${owner.stderr()} follower stderr=${follower.stderr()}`);
      expect(calls).toHaveLength(1);
      expect(new Set(calls.map((call) => call.instance))).toEqual(new Set(["owner"]));

      holdNext = true;
      const crashedCreate = await create(owner, authToken, {
        heroAssetId: heroTwo,
        projectId: project.id,
        deferExtraction: true,
      });
      await waitFor(() => calls.length === 2);
      expect(crashedCreate.body.dna.extractionStatus).toBe("running");
      await kill(owner.child);
      owned.delete(owner.child);

      const beforeExpiry = await create(follower, authToken, {
        heroAssetId: heroTwo,
        projectId: project.id,
        deferExtraction: true,
      });
      expect(beforeExpiry.body.id).toBe(crashedCreate.body.id);
      expect(beforeExpiry.body.dna.extractionStatus).toBe("running");
      expect(calls).toHaveLength(2);

      await prisma.$executeRaw`
        UPDATE "collection_dna"
        SET "extraction_deadline_at" = CURRENT_TIMESTAMP - INTERVAL '1 second'
        WHERE "collection_id" = ${crashedCreate.body.id}
      `;
      const expired = await get(follower, authToken, crashedCreate.body.id);
      expect(expired.body.dna.extractionStatus).toBe("unconfirmed");
      expect(expired.body.dna.extractionRetryable).toBe(true);
      expect(calls).toHaveLength(2);

      const retry = await postRetry(follower, authToken, crashedCreate.body.id, expired.body.dna.updatedAt);
      expect(retry.status).toBe(202);
      await waitFor(() => calls.length === 3);
      await waitFor(async () => (await get(follower, authToken, crashedCreate.body.id)).body.dna.extractionStatus === "ready");
      expect(calls).toHaveLength(3);
      expect(new Set(calls.map((call) => call.instance))).toEqual(new Set(["owner", "follower"]));
    } finally {
      releaseHeld?.();
      for (const child of owned) await closeChild(child);
      await prisma.user.delete({ where: { id: fixtureUser.id } });
    }
  }, 80_000);
});

async function startChild(instance: string, modelUrl: string, authToken: string, authUserId: string, email: string): Promise<{ child: ChildProcess; baseUrl: string; pid: number; stderr: () => string }> {
  const child = fork(fixture, [], {
    cwd: resolve(__dirname, "../../../"),
    env: {
      ...process.env,
      COLLECTION_FIXTURE_AUTH_TOKEN: authToken,
      COLLECTION_FIXTURE_AUTH_USER_ID: authUserId,
      COLLECTION_FIXTURE_EMAIL: email,
      COLLECTION_FIXTURE_INSTANCE: instance,
      COLLECTION_FIXTURE_MODEL_URL: modelUrl,
    },
    execArgv: ["--import", "tsx"],
    silent: true,
  });
  let stderr = "";
  const ready = await new Promise<ChildReady>((resolveReady, reject) => {
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    child.once("error", reject);
    child.once("message", (message: ChildReady) => resolveReady(message));
    child.once("exit", (code, signal) => reject(new Error(`系列提取子进程未就绪 code=${code ?? ""} signal=${signal ?? ""} ${stderr}`)));
  });
  return { child, baseUrl: `http://127.0.0.1:${ready.port}`, pid: ready.pid, stderr: () => stderr };
}

async function closeChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolveClose) => {
    child.once("exit", () => resolveClose());
    child.send({ action: "close" }, (error) => { if (error) resolveClose(); });
  });
}

async function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolveKill) => {
    child.once("exit", () => resolveKill());
    child.kill("SIGKILL");
  });
}

async function create(child: { baseUrl: string }, token: string, body: Record<string, unknown>): Promise<{ status: number; body: CollectionResponse }> {
  const response = await fetch(`${child.baseUrl}/collections`, {
    body: JSON.stringify(body),
    headers: { Cookie: `fashion_access_token=${token}`, "Content-Type": "application/json", Prefer: "respond-async" },
    method: "POST",
  });
  return { status: response.status, body: await response.json() as CollectionResponse };
}

async function get(child: { baseUrl: string }, token: string, id: string): Promise<{ status: number; body: CollectionResponse }> {
  const response = await fetch(`${child.baseUrl}/collections/${id}`, { headers: { Cookie: `fashion_access_token=${token}` } });
  return { status: response.status, body: await response.json() as CollectionResponse };
}

async function postRetry(child: { baseUrl: string }, token: string, id: string, expectedUpdatedAt: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${child.baseUrl}/collections/${id}/dna/extraction`, {
    body: JSON.stringify({ expectedUpdatedAt }),
    headers: { Cookie: `fashion_access_token=${token}`, "Content-Type": "application/json" },
    method: "POST",
  });
  return { status: response.status, body: await response.json() };
}

async function waitFor(check: () => boolean | Promise<boolean>, detail: () => string = () => ""): Promise<void> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
  }
  throw new Error(`跨进程验收等待超时 ${detail()}`);
}

async function listen(server: Server): Promise<void> {
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
}

async function consume(request: import("node:http").IncomingMessage): Promise<void> {
  await new Promise<void>((resolveConsume, reject) => {
    request.on("data", () => undefined);
    request.once("end", resolveConsume);
    request.once("error", reject);
  });
}

function modelResult() {
  return {
    stop_reason: "tool_use",
    content: [{
      type: "tool_use",
      name: "collection_dna",
      input: { fabrics: ["羊毛"], moodWords: ["克制"], palette: [{ hex: "#24303A", name: "夜蓝" }], silhouettes: ["茧型"] },
    }],
  };
}
