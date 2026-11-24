import { looks, wrapLook } from "./lookbook-data";

export type RunwayView = "ring" | "grid" | "focus";

// Every pose uses the same origin at the soles. The same DOM figure travels
// through the ring, contact sheet and close-up, including a reversed transition.
export function createLookbookScene(stage: HTMLElement) {
  const figures = Array.from(stage.querySelectorAll<HTMLElement>("[data-figure]"));
  const preference = matchMedia("(prefers-reduced-motion: reduce)");
  let width = 1;
  let height = 1;
  let base = 1;
  let unit = 1;
  let view: RunwayView = "ring";
  let current = 0;
  let position = preference.matches ? 0 : -.9;
  let goal = 0;
  let velocity = 0;
  let raf = 0;
  let previous = 0;
  let visible = true;
  let transitions: Animation[] = [];
  const distance = (from: number, to: number) =>
    wrapLook(to - from + looks.length / 2) - looks.length / 2;

  function pose(index: number) {
    const dimension = (x: number, y: number, scale: number, blur = 0, opacity = 1) =>
      ({ x, y, scale, blur, opacity });
    if (view === "grid") {
      const top = 80 * unit;
      const row = (height - top - 96 * unit) / 3;
      return dimension(width * ((index % 3) + .5) / 3, top + row * (Math.floor(index / 3) + 1) - 32 * unit,
        Math.max(42, Math.min(row - 40 * unit, width / 3 * 7 / 4 * .92)) / base);
    }
    if (view === "focus" && index === current) {
      const stacked = width <= 620;
      const edge = Math.max(14, 24 * unit);
      const paper = Math.max(240, Math.min(width * .2334, 360));
      const right = stacked ? width - edge : width - paper - 3 * edge;
      const left = stacked ? edge : 48 * unit;
      const y = stacked ? height * .59 : height - 96 * unit;
      const top = stacked ? 72 : 64 * unit;
      return dimension((left + right) / 2, y, Math.max(80, Math.min(y - top, (right - left) * 7 / 4)) / base);
    }
    const steps = distance(position, index);
    const angle = steps * Math.PI * 2 / looks.length;
    const narrow = width < 700;
    const radius = width * (narrow ? .58 : .44);
    const perspective = width * (narrow ? .96 : .8);
    const k = perspective / (perspective + radius * (1 - Math.cos(angle)));
    const near = Math.max(0, 1 - Math.abs(steps));
    const top = 136 * unit;
    const farY = top + (height - top) * .06 - 40 * unit;
    const nearY = height - (narrow ? 141 : 120) * unit - 40 * unit;
    const blur = Math.max(0, Math.min(6.5, Math.abs(steps) <= 1 ? 1.8 * Math.abs(steps) : 1.8 + (Math.abs(steps) - 1) * 2));
    return dimension(width / 2 + radius * Math.sin(angle) * k,
      farY + (nearY - farY) * k + height * .03 * near,
      k * (1 + .165 * near), blur * unit, view === "focus" ? 0 : 1);
  }

  function draw() {
    figures.forEach((figure, index) => {
      const { x, y, scale, blur, opacity } = pose(index);
      figure.style.transform = `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0) translate(-50%,-100%) scale(${scale.toFixed(5)})`;
      figure.style.zIndex = String(Math.round(scale * 1000));
      const filter = blur < .025 ? "none" : `blur(${blur.toFixed(2)}px)`;
      if (figure.style.filter !== filter) figure.style.filter = filter;
      figure.style.opacity = String(opacity);
      if (view !== "ring") figure.style.setProperty("--pin-scale", String(1 / scale));
    });
  }

  function cancelTransitions() {
    transitions.forEach((animation) => animation.cancel());
    transitions = [];
  }

  function stopSpring() {
    cancelAnimationFrame(raf);
    raf = 0;
    previous = 0;
  }

  function snap() {
    stopSpring();
    position = goal;
    velocity = 0;
    draw();
  }

  function tick(time: number) {
    const dt = Math.min((time - (previous || time - 16)) / 1000, .034) / 3;
    previous = time;
    for (let i = 0; i < 3; i++) {
      velocity += ((goal - position) * 95 - 2 * Math.sqrt(95) * velocity) * dt;
      position += velocity * dt;
    }
    if (Math.abs(goal - position) < .0005 && Math.abs(velocity) < .0005) return snap();
    draw();
    raf = requestAnimationFrame(tick);
  }

  function show(next: RunwayView, index: number, instant = false) {
    const old = view;
    const changing = next !== old;
    const animate = !instant && !preference.matches && visible && !document.hidden;
    const before = changing && animate ? figures.map((node) => {
      const css = getComputedStyle(node);
      return { figure: node, from: { transform: css.transform, filter: css.filter, opacity: css.opacity } };
    }) : [];
    if (changing || transitions.length) cancelTransitions();
    view = next;
    current = index;
    goal = position + distance(position, index);
    if (!changing && next === "ring" && animate) {
      if (!raf) raf = requestAnimationFrame(tick);
      return;
    }
    snap();
    if (!before.length) return;
    const gridSwitch = (old === "grid" || next === "grid") && old !== "focus" && next !== "focus";
    transitions = before.map(({ figure, from }, i) => {
      const delay = gridSwitch ? Math.round(Math.abs(distance(index, i))) * (next === "grid" ? 115 : 80) : 0;
      return figure.animate([from, { transform: figure.style.transform, opacity: figure.style.opacity, filter: figure.style.filter }], {
        delay, fill: "backwards", duration: gridSwitch ? 890 : (i === index ? 820 : 320),
        easing: gridSwitch ? "cubic-bezier(.7,0,.15,1)" : "cubic-bezier(.16,1,.3,1)",
      });
    });
  }

  function measure() {
    width = stage.clientWidth;
    height = stage.clientHeight;
    unit = Math.max(.7, Math.min(1.25, width / 1440));
    base = Math.max(120, (height - (width < 700 ? 295 : 274) * unit) / 1.12);
    stage.style.setProperty("--model-height", `${base}px`);
    cancelTransitions();
    draw();
    stage.dataset.ready = "true";
  }
  function pauseMotion() {
    if (document.hidden || preference.matches || !visible) { cancelTransitions(); snap(); }
  }
  const size = new ResizeObserver(measure);
  const inView = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? false;
    pauseMotion();
  });
  measure();
  size.observe(stage);
  inView.observe(stage);
  document.addEventListener("visibilitychange", pauseMotion);
  preference.addEventListener("change", pauseMotion);
  show("ring", 0);
  return {
    show,
    read: () => position,
    drag(value: number) {
      cancelTransitions();
      stopSpring();
      velocity = 0;
      goal = position = value;
      draw();
    },
    destroy() {
      stopSpring(); cancelTransitions(); size.disconnect(); inView.disconnect();
      document.removeEventListener("visibilitychange", pauseMotion);
      preference.removeEventListener("change", pauseMotion);
    },
  };
}
