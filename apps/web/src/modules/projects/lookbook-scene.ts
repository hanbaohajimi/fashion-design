import { looks, wrapLook } from "./lookbook-data";

export type RunwayView = "ring" | "grid" | "focus";

const enterEase = "cubic-bezier(.16,1,.3,1)";
const ringFrequency = 14; // Critically damped, in radians per second.
const gridTiming = {
  enter: { duration: 540, step: 42 },
  leave: { duration: 460, step: 32 },
  reverse: { duration: 340, step: 16 },
};

// Every pose uses the same origin at the soles. The same DOM figure travels
// through the ring, contact sheet and close-up, including a reversed transition.
export function createLookbookScene(stage: HTMLElement) {
  const figures = Array.from(stage.querySelectorAll<HTMLElement>("[data-figure]"));
  const preference = matchMedia("(prefers-reduced-motion: reduce)");
  let width = 1;
  let height = 1;
  let header = 0;
  let floor = 0;
  let base = 1;
  let unit = 1;
  let view: RunwayView = "ring";
  let fromGrid = false;
  let current = 0;
  let position = preference.matches ? 0 : -.9;
  let goal = 0;
  let velocity = 0;
  let raf = 0;
  let previous = 0;
  let dragging = false;
  let visible = true;
  let transitions: Animation[] = [];
  const distance = (from: number, to: number) =>
    wrapLook(to - from + looks.length / 2) - looks.length / 2;

  function pose(index: number) {
    const dimension = (x: number, y: number, scale: number, blur = 0, opacity = 1) =>
      ({ x, y, scale, blur, opacity });
    if (view === "grid" || (view === "focus" && fromGrid && index !== current)) {
      const top = header + 4;
      const row = (height - top - 16 * unit) / 3;
      const column = width * (width < 560 ? .32 : .29);
      const caption = width < 700 ? 28 : 36;
      const model = Math.max(42, Math.min(row - caption - 8, column * 7 / 4 * .9));
      const center = top + row * (Math.floor(index / 3) + .5);
      return dimension(width / 2 + column * (index % 3 - 1), center + (model - caption) / 2,
        model / base, 0, view === "focus" ? 0 : 1);
    }
    if (view === "focus" && index === current) {
      const stacked = width <= 620;
      const edge = Math.max(14, 24 * unit);
      const paper = Math.max(240, Math.min(width * .2334, 360));
      const right = stacked ? width - edge : width - paper - 3 * edge;
      const left = stacked ? edge : 48 * unit;
      const y = stacked ? height * .59 : height - 96 * unit;
      const top = stacked ? 72 : header - 8;
      return dimension((left + right) / 2, y, Math.max(80, Math.min(y - top, (right - left) * 7 / 4)) / base);
    }
    const steps = distance(position, index);
    const angle = steps * Math.PI * 2 / looks.length;
    const narrow = width < 700;
    const radius = width * (narrow ? .58 : .44);
    const perspective = width * (narrow ? .96 : .8);
    const k = perspective / (perspective + radius * (1 - Math.cos(angle)));
    const near = Math.max(0, 1 - Math.abs(steps));
    const farY = header + (height - header) * .09;
    const nearY = floor - height * .03;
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

  function capture() {
    return figures.map((figure) => {
      const css = getComputedStyle(figure);
      return { figure, from: { transform: css.transform, filter: css.filter, opacity: css.opacity } };
    });
  }

  const transitioning = () => transitions.some((animation) => animation.playState === "running");

  function cancelTransitions() {
    transitions.forEach((animation) => animation.cancel());
    transitions = [];
  }

  function resumeRing() {
    if (!transitioning()) return;
    const before = capture();
    cancelTransitions();
    // The implicit end frame follows the live ring as the user drags or steps.
    transitions = before.map(({ figure, from }) =>
      figure.animate([from, {}], { duration: 180, easing: enterEase }));
  }

  function stopSpring() {
    cancelAnimationFrame(raf);
    raf = 0;
    previous = 0;
  }

  function snap() {
    stopSpring();
    dragging = false;
    position = goal;
    velocity = 0;
    draw();
  }

  function tick(time: number) {
    if (dragging) {
      raf = 0;
      draw();
      return;
    }
    const dt = Math.min((time - (previous || time - 16)) / 1000, .034) / 3;
    previous = time;
    for (let i = 0; i < 3; i++) {
      velocity += ((goal - position) * ringFrequency ** 2 - 2 * ringFrequency * velocity) * dt;
      position += velocity * dt;
    }
    if (Math.abs(goal - position) < .0005 && Math.abs(velocity) < .01) return snap();
    draw();
    raf = requestAnimationFrame(tick);
  }

  function show(next: RunwayView, index: number, instant = false) {
    const old = view;
    const changing = next !== old;
    const animate = !instant && !preference.matches && visible && !document.hidden;
    if (!changing && animate && !dragging && current === index && position === goal) return;
    const reversing = transitioning();
    const before = changing && animate ? capture() : [];
    if (changing && next === "focus") fromGrid = old === "grid";
    view = next;
    current = index;
    goal = position + distance(position, index);
    if (!changing && next === "ring" && animate) {
      if (!dragging) resumeRing();
      dragging = false;
      if (!raf) raf = requestAnimationFrame(tick);
      return;
    }
    cancelTransitions();
    snap();
    if (!before.length) return;
    const gridSwitch = (old === "grid" || next === "grid") && old !== "focus" && next !== "focus";
    const timing = gridTiming[reversing ? "reverse" : next === "grid" ? "enter" : "leave"];
    transitions = before.map(({ figure, from }, i) => {
      const delay = gridSwitch ? Math.round(Math.abs(distance(index, i))) * timing.step : 0;
      const duration = gridSwitch ? timing.duration : i === index ? 460 : 200;
      if (next === "grid") figure.style.setProperty("--caption-delay", `${delay + duration - 100}ms`);
      return figure.animate([from, { transform: figure.style.transform, opacity: figure.style.opacity, filter: figure.style.filter }], {
        delay, fill: "backwards", duration,
        easing: gridSwitch ? "cubic-bezier(.45,0,.18,1)" : enterEase,
      });
    });
  }

  function measure() {
    width = stage.clientWidth;
    height = stage.clientHeight;
    // Use the visible rails' CSS dimensions even when the dock is unmounted.
    const rails = getComputedStyle(stage);
    header = Number.parseFloat(rails.paddingTop) || 0;
    const dock = Number.parseFloat(rails.paddingBottom) || 0;
    floor = height - dock - Math.min(36, height * .032);
    unit = Math.max(.7, Math.min(1.25, width / 1440));
    const ceiling = header + height * .064 + (width < 700 ? 42 : 0);
    base = Math.max(120, Math.min((floor - ceiling) / 1.1, width * .81));
    floor -= Math.max(0, floor - ceiling - base * 1.1) / 2;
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
      if (!dragging) resumeRing();
      dragging = true;
      previous = 0;
      velocity = 0;
      goal = position = value;
      if (!raf) raf = requestAnimationFrame(tick);
    },
    destroy() {
      stopSpring(); cancelTransitions(); size.disconnect(); inView.disconnect();
      document.removeEventListener("visibilitychange", pauseMotion);
      preference.removeEventListener("change", pauseMotion);
    },
  };
}
