import { createPearlRenderer } from "./pearl-renderer";

const MATERIAL_PLAYBACK_RATE = 6;

export function mountPearlMotion(orb: HTMLElement, image: HTMLImageElement) {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const canvas = document.createElement("canvas");
  let gl: WebGLRenderingContext | null = null;
  let renderer: ReturnType<typeof createPearlRenderer> = null;
  let disposed = false;
  let unavailable = false;
  let inView = typeof IntersectionObserver === "undefined";
  let frame: number | null = null;
  let previous: number | null = null;
  let materialTime = 0;
  const pointer = { x: 0, y: 0 };
  const target = { x: 0, y: 0 };

  function stop() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    previous = null;
  }

  function tick(timestamp: number) {
    const dt = previous === null ? 0 : Math.min((timestamp - previous) / 1000, 0.15);
    previous = timestamp;
    materialTime += dt * MATERIAL_PLAYBACK_RATE;
    const follow = 1 - Math.exp(-Math.max(dt, 0.016) * 5);
    pointer.x += (target.x - pointer.x) * follow;
    pointer.y += (target.y - pointer.y) * follow;
    renderer?.draw(materialTime, pointer.x, pointer.y);
    frame = requestAnimationFrame(tick);
  }

  function resize() {
    const side = Math.max(1, Math.round(orb.clientWidth * Math.min(window.devicePixelRatio || 1, 2)));
    if (canvas.width !== side || canvas.height !== side) {
      canvas.width = canvas.height = side;
    }
  }

  function synchronize() {
    if (disposed) return;
    if (unavailable || reducedMotion.matches || document.hidden || !inView || !image.complete || !image.naturalWidth) {
      stop();
      orb.dataset.renderMode = "static";
      return;
    }
    if (frame !== null) return;
    if (!renderer) {
      try {
        gl = canvas.getContext("webgl", { alpha: true, depth: false, stencil: false, powerPreference: "low-power" });
        renderer = gl && createPearlRenderer(gl, image);
      } catch {
        // Browsers may deny graphics contexts. The same texture is already visible.
      }
      if (!renderer) {
        unavailable = true;
        return;
      }
      orb.append(canvas);
    }
    resize();
    renderer.draw(materialTime, pointer.x, pointer.y);
    orb.dataset.renderMode = "webgl";
    frame = requestAnimationFrame(tick);
  }

  function onContextLost(event: Event) {
    event.preventDefault();
    unavailable = true;
    renderer = null;
    synchronize();
  }

  function onContextRestored() {
    unavailable = false;
    synchronize();
  }

  function pointerMove(event: PointerEvent) {
    if (event.pointerType === "touch" || frame === null) return;
    const bounds = orb.getBoundingClientRect();
    target.x = Math.max(-1, Math.min(1, (event.clientX - bounds.left) / bounds.width * 2 - 1));
    target.y = Math.max(-1, Math.min(1, 1 - (event.clientY - bounds.top) / bounds.height * 2));
  }

  function pointerLeave() {
    target.x = 0;
    target.y = 0;
  }

  const intersection = inView ? null : new IntersectionObserver(([entry]) => {
    inView = entry?.isIntersecting ?? false;
    synchronize();
  });
  intersection?.observe(orb);
  canvas.addEventListener("webglcontextlost", onContextLost);
  canvas.addEventListener("webglcontextrestored", onContextRestored);
  orb.addEventListener("pointermove", pointerMove);
  orb.addEventListener("pointerleave", pointerLeave);
  image.addEventListener("load", synchronize);
  reducedMotion.addEventListener("change", synchronize);
  document.addEventListener("visibilitychange", synchronize);
  window.addEventListener("resize", resize);
  synchronize();

  return () => {
    disposed = true;
    stop();
    intersection?.disconnect();
    canvas.removeEventListener("webglcontextlost", onContextLost);
    canvas.removeEventListener("webglcontextrestored", onContextRestored);
    orb.removeEventListener("pointermove", pointerMove);
    orb.removeEventListener("pointerleave", pointerLeave);
    image.removeEventListener("load", synchronize);
    reducedMotion.removeEventListener("change", synchronize);
    document.removeEventListener("visibilitychange", synchronize);
    window.removeEventListener("resize", resize);
    renderer?.dispose();
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    canvas.remove();
    orb.dataset.renderMode = "static";
  };
}
