import type { FittingOrbitPlayerData } from "@fashion/shared";

export type TurntableCover = "front" | "back" | null;
export type TurntablePlayback = { angle: number; auto: boolean; painted: boolean; width: number; height: number };
type Controls = { viewport: HTMLDivElement; canvas: HTMLCanvasElement; slider: HTMLInputElement; degrees: HTMLOutputElement };
type Feedback = { setCover: (cover: TurntableCover) => void; setAutoplay: (on: boolean) => void;
  setShowPins: (show: boolean) => void; setReadError: (failed: boolean) => void };
const wrap = (value: number, modulus: number) => (value % modulus + modulus) % modulus;
const difference = (from: number, to: number) => wrap(to - from + 180, 360) - 180;
const idleMs = 3000;

export function createTurntablePlayer(media: FittingOrbitPlayerData, controls: Controls, feedback: Feedback, previous?: TurntablePlayback) {
  const { viewport, canvas, slider, degrees } = controls;
  const ctx = canvas.getContext("2d");
  const { frameWidth: w, frameHeight: h, frameCount, sheetCount, columns, rows } = media;
  const capacity = columns * rows;
  const ready = new Map<number, HTMLImageElement>();
  const loading = new Set<number>();
  const failed = new Set<number>();
  const resident = Math.min(sheetCount, Math.max(3, Math.floor(128 * 1024 ** 2 / (w * h * capacity * 4))));
  let wanted: number[] = [];
  let center = -1, direction = 1;
  let alive = true, raf = 0, wake = 0;
  let angle = previous?.angle ?? 0, velocity = 0, lastTick = performance.now(), resumeAt = lastTick + idleMs;
  let move: { from: number; to: number; start: number } | null = null;
  let drag: { id: number; x: number; start: number; at: number; speed: number; scale: number } | null = null;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let auto = previous?.auto ?? !reduced.matches;
  let cover: TurntableCover = previous?.painted && previous.width === w && previous.height === h ? null : "front";
  let pins = true, hasError = false, shownAngle = -1;
  let drawnA = -1, drawnB = -1, drawnMix = -1;

  function schedule() {
    if (alive && !raf && !document.hidden) raf = requestAnimationFrame(tick);
  }

  function loadWanted() {
    for (const index of wanted) {
      if (!alive || loading.size >= 2) return;
      if (ready.has(index) || loading.has(index) || failed.has(index)) continue;
      const url = media.sheets[index];
      if (!url) { failed.add(index); continue; }
      loading.add(index);
      const image = new Image();
      image.decoding = "async";
      image.src = url;
      void image.decode().then(() => {
        if (alive && wanted.includes(index)) ready.set(index, image);
      }).catch(() => { if (alive) failed.add(index); }).finally(() => {
        loading.delete(index);
        if (alive) { schedule(); loadWanted(); }
      });
    }
  }

  function warm(index: number, forward: number) {
    if (index === center && forward === direction) return;
    center = index; direction = forward;
    const nearby = new Set([index]);
    for (let step = 1; nearby.size < resident; step++) {
      nearby.add(wrap(index + step * forward, sheetCount));
      if (nearby.size < resident) nearby.add(wrap(index - step * forward, sheetCount));
      if (step === 1 && index === 0 && nearby.size < resident) nearby.add(Math.floor(frameCount / 2 / capacity));
    }
    wanted = [...nearby];
    for (const cached of ready.keys()) if (!nearby.has(cached)) ready.delete(cached);
    loadWanted();
  }

  function setCover(next: TurntableCover) {
    if (cover !== next) { cover = next; feedback.setCover(next); }
  }

  function tile(context: CanvasRenderingContext2D, image: HTMLImageElement, index: number) {
    const cell = index % capacity;
    context.drawImage(image, cell % columns * w, Math.floor(cell / columns) * h, w, h, 0, 0, w, h);
  }

  function paint() {
    const normalized = wrap(angle, 360);
    const label = Math.round(normalized) % 360;
    if (label !== shownAngle) {
      shownAngle = label;
      slider.value = String(label);
      degrees.value = `${String(label).padStart(3, "0")}°`;
    }
    const position = normalized / 360 * frameCount;
    const advance = drag?.speed || velocity || (move ? difference(move.from, move.to) : direction);
    let a = Math.floor(position), b = (a + 1) % frameCount;
    let mix = Math.round((position - a) * 256) / 256;
    if (frameCount < 64) mix = Math.round(mix); // Widely separated poses should not be crossfaded.
    if (mix === 1) { a = b; mix = 0; }
    if (!mix) b = a;
    const sheetA = Math.floor(a / capacity), sheetB = Math.floor(b / capacity);
    warm(sheetA, advance < 0 ? -1 : 1);
    const error = failed.has(sheetA) || failed.has(sheetB);
    if (hasError !== error) { hasError = error; feedback.setReadError(error); }
    const show = !drag && !move && Math.abs(velocity) < 0.5 && Math.abs(difference(normalized, 0)) <= 5;
    if (show !== pins) { pins = show; feedback.setShowPins(show); }

    const first = ready.get(sheetA), second = ready.get(sheetB);
    const image = first ?? second;
    if (!image || !ctx) {
      if (label === 0) setCover("front");
      if (label === 180) setCover("back");
      return;
    }
    if (!first) a = b;
    if (!second || a === b) { b = a; mix = 0; }
    if (drawnA !== a || drawnB !== b || drawnMix !== mix) {
      ctx.clearRect(0, 0, w, h);
      ctx.globalAlpha = 1 - mix;
      tile(ctx, image, a);
      if (mix && second) {
        // Add premultiplied contributions: shared opaque fabric stays opaque between frames.
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = mix;
        tile(ctx, second, b);
        ctx.globalCompositeOperation = "source-over";
      }
      ctx.globalAlpha = 1;
      drawnA = a; drawnB = b; drawnMix = mix;
    }
    setCover(null);
  }

  function tick(now: number) {
    raf = 0;
    const dt = Math.min(40, Math.max(0, now - lastTick));
    lastTick = now;
    if (move) {
      const t = Math.min(1, (now - move.start) / 450);
      const eased = t * t * (3 - 2 * t);
      angle = move.from + difference(move.from, move.to) * eased;
      if (t === 1 || Math.abs(difference(angle, move.to)) < 0.45) { angle = move.to; move = null; }
    } else if (!drag) {
      const cruise = auto && now >= resumeAt ? 16.2 : 0;
      velocity = cruise + (velocity - cruise) * Math.exp(-dt / (cruise ? 360 : 85));
      if (!cruise && Math.abs(velocity) < 0.15) velocity = 0;
      angle = wrap(angle + velocity * dt / 1000, 360);
    }
    paint();
    if (!drag && (move || velocity !== 0 || (auto && now >= resumeAt))) schedule();
    else if (!drag && auto && !wake) wake = window.setTimeout(() => { wake = 0; schedule(); }, Math.max(0, resumeAt - now));
  }

  function setAuto(on: boolean) {
    auto = on; velocity = 0; resumeAt = performance.now();
    window.clearTimeout(wake); wake = 0;
    feedback.setAutoplay(on); schedule();
  }

  function seek(value: number, smooth: boolean) {
    setAuto(false);
    move = smooth && !reduced.matches ? { from: angle, to: value, start: performance.now() } : null;
    if (!move) angle = wrap(value, 360);
  }

  function begin(event: PointerEvent) {
    if (drag || event.button !== 0 || (event.target instanceof Element && event.target.closest("button"))) return;
    window.clearTimeout(wake); wake = 0;
    move = null; velocity = 0;
    drag = { id: event.pointerId, x: event.clientX, start: event.clientX, at: event.timeStamp, speed: 0,
      scale: 360 / Math.max(280, viewport.clientWidth * 0.8) };
    viewport.setPointerCapture(event.pointerId);
    viewport.dataset.dragging = "true";
    schedule();
  }

  function updateDrag(event: PointerEvent) {
    if (drag?.id !== event.pointerId || event.clientX === drag.x) return;
    const delta = (drag.x - event.clientX) * drag.scale;
    const dt = Math.max(4, event.timeStamp - drag.at);
    drag.speed += (delta * 1000 / dt - drag.speed) * (1 - Math.exp(-dt / 40));
    drag.x = event.clientX; drag.at = event.timeStamp;
    angle = wrap(angle + delta, 360);
    schedule();
  }

  function end(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return;
    if (event.type === "pointerup") updateDrag(event);
    if (event.type === "pointerup" && !reduced.matches && event.timeStamp - drag.at < 75 && Math.abs(drag.x - drag.start) > 3) {
      velocity = Math.max(-150, Math.min(150, drag.speed));
    }
    drag = null; delete viewport.dataset.dragging;
    resumeAt = performance.now() + idleMs;
    schedule();
  }

  function visibility() {
    if (!document.hidden) { lastTick = performance.now(); schedule(); }
  }
  function preference() { if (reduced.matches) { move = null; setAuto(false); } }
  viewport.addEventListener("pointerdown", begin);
  viewport.addEventListener("pointermove", updateDrag);
  viewport.addEventListener("pointerup", end);
  viewport.addEventListener("pointercancel", end);
  viewport.addEventListener("lostpointercapture", end);
  document.addEventListener("visibilitychange", visibility);
  reduced.addEventListener("change", preference);
  feedback.setAutoplay(auto); feedback.setCover(cover); feedback.setShowPins(pins); feedback.setReadError(false);
  schedule();
  return { seek, setAuto, retry() { failed.clear(); loadWanted(); schedule(); }, dispose() {
    alive = false; cancelAnimationFrame(raf); window.clearTimeout(wake);
    viewport.removeEventListener("pointerdown", begin);
    viewport.removeEventListener("pointermove", updateDrag);
    viewport.removeEventListener("pointerup", end);
    viewport.removeEventListener("pointercancel", end);
    viewport.removeEventListener("lostpointercapture", end);
    document.removeEventListener("visibilitychange", visibility);
    reduced.removeEventListener("change", preference);
    if (drag && viewport.hasPointerCapture(drag.id)) viewport.releasePointerCapture(drag.id);
    delete viewport.dataset.dragging;
    ready.clear();
    return { angle, auto, painted: drawnA !== -1, width: w, height: h };
  } };
}
