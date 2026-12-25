"use client";

import Image from "next/image";
import Link from "next/link";
import { BRAND_NAME } from "../../brand";
import {
  useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type CSSProperties, type KeyboardEvent, type PointerEvent,
} from "react";
import { lookImage, lookNumber, looks, packshot, wrapLook } from "./lookbook-data";
import { createLookbookScene, type RunwayView } from "./lookbook-scene";
import s from "./runway-gallery.module.css";
import { TooltipButton } from "../../components/WarmTooltip";

const lookCount = String(looks.length).padStart(2, "0");

function watchMotion(notify: () => void) {
  const media = matchMedia("(prefers-reduced-motion: reduce)");
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}
const motionReduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const serverMotion = () => true;

function PieceThumb({ index, item }: { index: number; item: number }) {
  return <span className={s.thumb} aria-hidden="true" style={packshot(index, item)} />;
}

function ViewIcon({ mode }: { mode: "ring" | "grid" | "index" }) {
  return (
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      {mode === "ring" && <>
        <ellipse cx="12" cy="12" rx="9.5" ry="5" />
        <circle cx="12" cy="17" r="2" fill="currentColor" />
      </>}
      {mode === "grid" && (
        <path strokeWidth="3.5" strokeDasharray="3.5 3" d="M3.75 5.5h16.5m-16.5 6.5h16.5m-16.5 6.5h16.5" />
      )}
      {mode === "index" && <path d="M3 6h2m3 0h13M3 12h2m3 0h13M3 18h2m3 0h13" />}
    </svg>
  );
}

function Arrow() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4">
      <path d="M2 10h15m-6-6 6 6-6 6" />
    </svg>
  );
}

function Receipt({ index, selected, onSelect, onStep }: {
  index: number;
  selected: number;
  onSelect: (item: number) => void;
  onStep: (offset: number) => void;
}) {
  const look = looks[index] ?? looks[0];
  return (
    <aside className={s.receipt} aria-label="款式单">
      <header><span className={s.receiptBrand} lang="en">{BRAND_NAME}</span><span>LOOKBOOK　/　VOL. 01</span></header>
      <div className={s.receiptSwitch} role="group" aria-label="切换造型">
        <TooltipButton aria-label="上一套造型" aria-keyshortcuts="ArrowLeft" type="button" data-tooltip-escape-owner onClick={() => onStep(-1)}>
          <Arrow />
        </TooltipButton>
        <span>LOOK {lookNumber(index)} / {lookCount}</span>
        <TooltipButton aria-label="下一套造型" aria-keyshortcuts="ArrowRight" type="button" data-tooltip-escape-owner onClick={() => onStep(1)}>
          <Arrow />
        </TooltipButton>
      </div>
      <h3 aria-live="polite" aria-atomic="true">{look.name}</h3>
      <ol>{look.pieces.map((piece, item) => (
        <li key={piece.english}>
          <button type="button" aria-pressed={selected === item} onClick={() => onSelect(item)}
            onFocus={() => onSelect(item)} onPointerEnter={(event) => { if (event.pointerType === "mouse") onSelect(item); }}>
            <span className={s.lineNumber}>{lookNumber(item)}</span>
            <span><strong>{piece.name}</strong><em>{piece.english}</em></span>
            <PieceThumb index={index} item={item} />
          </button>
        </li>
      ))}</ol>
      <p className={s.receiptNote} aria-live="polite">{(look.pieces[selected] ?? look.pieces[0]).detail}</p>
      <Link className={s.paperAction} href="/login">进入设计工作室</Link>
      <footer><span className={s.barcode} aria-hidden="true" /><span>系列造型档案　/　{lookNumber(index)} OF {lookCount}</span></footer>
    </aside>
  );
}

interface Drag {
  id: number; x: number; y: number; base: number; stride: number; moving: boolean;
  samples: { x: number; t: number }[];
}

export function RunwayGallery() {
  const [view, setView] = useState<RunwayView>("ring");
  const [active, setActive] = useState(0);
  const [selected, setSelected] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [animateEntry, setAnimateEntry] = useState(true);
  const reduced = useSyncExternalStore(watchMotion, motionReduced, serverMotion);
  const stage = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof createLookbookScene> | null>(null);
  const cursor = useRef<HTMLSpanElement>(null);
  const catalog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const origin = useRef("");
  const previousView = useRef<RunwayView>("ring");
  const drag = useRef<Drag | null>(null);
  const ignoreClick = useRef(0);
  const wheel = useRef({ distance: 0, last: 0, lockedUntil: 0 });
  const look = looks[active] ?? looks[0];

  useLayoutEffect(() => {
    if (!stage.current) return;
    const instance = createLookbookScene(stage.current);
    scene.current = instance;
    return () => { instance.destroy(); scene.current = null; };
  }, []);

  useLayoutEffect(() => {
    if (view === "focus") {
      closeButton.current?.focus({ preventScroll: true });
    } else if (origin.current) {
      stage.current?.parentElement
        ?.querySelector<HTMLButtonElement>(`[data-return-focus="${origin.current}"]`)?.focus({ preventScroll: true });
      origin.current = "";
    }
  }, [view]);

  function display(mode: RunwayView, index: number, instant = false) {
    const next = wrapLook(index);
    scene.current?.show(mode, next, instant);
    if (mode !== view || instant) setAnimateEntry(!instant);
    setView(mode);
    setActive(next);
    if (cursor.current) cursor.current.dataset.state = "off";
  }

  function openLook(index: number, item: number, trigger: HTMLElement, instant: boolean) {
    setPlaying(false);
    previousView.current = view;
    origin.current = trigger.dataset.returnFocus ?? "";
    setSelected(item);
    display("focus", index, instant);
  }

  function closeLook(instant = false) {
    display(previousView.current, active, instant);
  }

  const advance = useEffectEvent(() => display("ring", active + 1));
  useEffect(() => {
    const node = stage.current;
    if (!node || !playing || reduced || view !== "ring") return;
    let inView = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const synchronize = () => {
      clearInterval(timer);
      if (inView && !document.hidden) timer = setInterval(advance, 5000);
    };
    const observer = new IntersectionObserver(([entry]) => {
      inView = Boolean(entry && entry.intersectionRatio >= .3);
      synchronize();
    }, { threshold: .3 });
    observer.observe(node);
    document.addEventListener("visibilitychange", synchronize);
    return () => { clearInterval(timer); observer.disconnect(); document.removeEventListener("visibilitychange", synchronize); };
  }, [playing, reduced, view]);

  const onWheel = useEffectEvent((event: WheelEvent) => {
    if (view !== "ring" || event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    event.preventDefault();
    setPlaying(false);
    const now = performance.now();
    const input = wheel.current;
    if (now < input.lockedUntil) return;
    if (now - input.last > 180) input.distance = 0;
    input.last = now;
    input.distance += event.deltaX * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerWidth : 1);
    if (Math.abs(input.distance) < 45) return;
    display("ring", active + Math.sign(input.distance));
    input.distance = 0;
    input.lockedUntil = now + 520;
  });
  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    const handler = (event: WheelEvent) => onWheel(event);
    node.addEventListener("wheel", handler, { passive: false });
    return () => node.removeEventListener("wheel", handler);
  }, []);

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const node = event.currentTarget;
    const session = drag.current;
    if (view !== "focus" && event.pointerType === "mouse" && cursor.current) {
      const bounds = node.getBoundingClientRect();
      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;
      // Use the native pointer where the 70px cursor would be clipped by the stage.
      if (Math.min(x, y, bounds.width - x, bounds.height - y) < 35) {
        cursor.current.dataset.state = "off";
      } else {
        const actor = (event.target as HTMLElement).closest<HTMLElement>("[data-figure]");
        cursor.current.style.transform = `translate3d(${x}px,${y}px,0)`;
        cursor.current.dataset.state = session?.moving ? "dragging" : actor
          ? (view === "grid" || Number(actor.dataset.figure) === active ? "view" : "dot") : (view === "grid" ? "off" : "drag");
      }
    }
    if (!session || event.pointerId !== session.id || view !== "ring") return;
    const dx = event.clientX - session.x;
    const dy = event.clientY - session.y;
    if (!session.moving) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { drag.current = null; return; }
      if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      // A turn may have advanced since pointerdown, before the drag threshold.
      session.base = scene.current?.read() ?? active;
      session.stride = Math.max(100, node.clientWidth * .3);
      session.moving = true;
      setPlaying(false);
      node.setPointerCapture(event.pointerId);
    }
    const next = session.base - dx / session.stride;
    scene.current?.drag(next);
    setActive(wrapLook(Math.round(next)));
    session.samples.push({ x: event.clientX, t: event.timeStamp });
    if (session.samples.length > 6) session.samples.shift();
  }

  function finishDrag(event: PointerEvent<HTMLDivElement>, canceled = false) {
    const session = drag.current;
    if (!session || session.id !== event.pointerId) return;
    drag.current = null;
    if (!session.moving) return;
    const node = event.currentTarget;
    if (node.hasPointerCapture(event.pointerId)) node.releasePointerCapture(event.pointerId);
    ignoreClick.current = performance.now() + 90;
    const first = session.samples[0];
    const last = session.samples.at(-1);
    const speed = !canceled && first && last && event.timeStamp - last.t <= 110
      ? (last.x - first.x) / Math.max(1, last.t - first.t) : 0;
    const base = Math.round(session.base);
    let to = Math.round((scene.current?.read() ?? base) - speed * 160 / session.stride);
    if (to === base && Math.abs(speed) > .3) to -= Math.sign(speed);
    display("ring", Math.max(base - 2, Math.min(base + 2, to)));
  }

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.altKey || event.metaKey || view === "focus") return;
    const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 }[event.key];
    if (!offset || (Math.abs(offset) === 3 && view !== "grid")) return;
    event.preventDefault();
    setPlaying(false);
    const next = wrapLook(active + offset);
    display(view, next, true);
    stage.current?.querySelector<HTMLButtonElement>(`[data-figure="${next}"] [data-hit]`)?.focus({ preventScroll: true });
  }

  function openCatalog(event: React.MouseEvent<HTMLButtonElement>) {
    setPlaying(false);
    if (catalog.current) catalog.current.dataset.instant = String(event.detail === 0);
    catalog.current?.showModal();
    catalog.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
  }

  function stepLook(offset: number, instant: boolean) {
    setPlaying(false);
    display("ring", active + offset, instant);
  }

  function stepDetail(offset: number) {
    const next = wrapLook(active + offset);
    if (origin.current.startsWith("model-")) origin.current = `model-${next}`;
    setSelected(0);
    display("focus", next, true);
  }

  function detailKeys(event: KeyboardEvent<HTMLElement>) {
    if (view !== "focus" || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeLook(true);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      // Pins and receipt rows are replaced when moving to another outfit.
      if (event.target instanceof Element && event.target.closest("[aria-pressed]")) {
        closeButton.current?.focus({ preventScroll: true });
      }
      stepDetail(event.key === "ArrowLeft" ? -1 : 1);
    }
  }

  return (
    <section id="inspiration" className={s.deck} data-lookbook data-view={view} data-enter={animateEntry}
      aria-label={`${BRAND_NAME} 系列秀场`} onKeyDownCapture={() => setAnimateEntry(false)} onKeyDown={detailKeys}>
      <h1 className={s.sr}>{BRAND_NAME} AI 服装设计工作室 · 系列秀场</h1>
      <header className={s.header}>
        <a className={s.brand} href="#top" aria-label={`${BRAND_NAME} 首页`}>
          <Image className={s.stamp} src="/branding/logo-original-transparent-256.webp" alt="" width={44} height={44} unoptimized />
          {BRAND_NAME}
        </a>
        <span className={s.volume}><span>系列秀场</span> LOOKBOOK VOL. 01</span>
        <nav aria-label="公开页面导航" inert={view === "focus"}>
          <a className={s.storyLink} href="#process">设计手记<Arrow /></a>
          <Link className={s.pill} href="/login">开始创作<Arrow /></Link>
        </nav>
      </header>
      <div className={s.stage} ref={stage} role="group" aria-roledescription={view === "grid" ? "造型总览" : "造型轮播"}
        aria-label="系列造型，左右方向键换款，回车查看" onKeyDown={keys}
        onFocusCapture={(event) => { if (event.target.matches(":focus-visible")) setPlaying(false); }}
        onPointerDown={(event) => {
          if (view !== "ring" || !event.isPrimary || event.button !== 0) return;
          setPlaying(false);
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, base: 0, stride: 1,
            moving: false, samples: [{ x: event.clientX, t: event.timeStamp }] };
        }}
        onPointerMove={pointerMove} onPointerUp={(event) => finishDrag(event)}
        onPointerCancel={(event) => finishDrag(event, true)} onLostPointerCapture={(event) => finishDrag(event, true)}
        onPointerLeave={() => {
          if (!drag.current?.moving) drag.current = null;
          if (cursor.current) cursor.current.dataset.state = "off";
        }}>
        {looks.map((outfit, index) => {
          const focused = view === "focus" && active === index;
          return (
            <div key={outfit.name} className={s.figure} data-figure={index} data-active={active === index}
              aria-hidden={view === "focus" && !focused} inert={view === "focus" && !focused}
              style={{ "--foot": `${outfit.foot * 100}%` } as CSSProperties}>
              <span className={s.shadow} aria-hidden="true" />
              <div className={s.lift}>
                {/* The reference supplies two finished transparent WebPs with matching framing. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className={s.model} alt={`${outfit.name} 全身造型`} src={lookImage(index, true)}
                  srcSet={`${lookImage(index, true)} 571w, ${lookImage(index)} 914w`}
                  sizes={focused ? "914px" : "(min-width: 1700px) 500px, (min-width: 800px) 360px, 200px"}
                  width="914" height="1616" draggable={false} fetchPriority={index === 0 ? "high" : "auto"} />
                {focused && outfit.pieces.map((piece, item) => (
                  <button key={piece.english} type="button" className={s.pin}
                    style={{ left: `${piece.x}%`, top: `${piece.y}%`, "--order": item } as CSSProperties}
                    data-side={piece.x > 63 ? "left" : "right"} aria-label={`${lookNumber(item)} ${piece.name}`}
                    aria-pressed={selected === item} onFocus={() => setSelected(item)}
                    onPointerEnter={(event) => { if (event.pointerType === "mouse") setSelected(item); }}
                    onClick={() => setSelected(item)}><span>{lookNumber(item)}</span><em>{piece.name}</em></button>
                ))}
              </div>
              {view !== "focus" && <button type="button" data-hit data-return-focus={`model-${index}`} className={s.hit} tabIndex={index === active ? 0 : -1}
                aria-label={`造型 ${lookNumber(index)} ${outfit.name}`} onClick={(event) => {
                  if (performance.now() < ignoreClick.current) return;
                  setPlaying(false);
                  if (view === "grid" || index === active) openLook(index, 0, event.currentTarget, event.detail === 0);
                  else display("ring", index, event.detail === 0);
                }} />}
              {view === "grid" && <span className={s.gridName}><span>{lookNumber(index)}</span>{outfit.name}</span>}
            </div>
          );
        })}
        <span ref={cursor} className={s.cursor} data-state="off" aria-hidden="true"><i /></span>
      </div>
      {view === "focus" ? <>
        <div className={s.detailHead}><h2>{lookNumber(active)}. <em>{look.name}</em></h2>
          <TooltipButton ref={closeButton} className={s.close} type="button" data-tooltip-escape-owner aria-label="关闭款式单" onClick={(event) => closeLook(event.detail === 0)}>×</TooltipButton></div>
        <Receipt index={active} selected={selected} onSelect={setSelected} onStep={stepDetail} />
        <p className={s.detailHint}>点选编号查看单品　·　左右方向键换款</p>
      </> : <>
        <TooltipButton type="button" className={s.catalogTab} aria-haspopup="dialog" title="造型目录" aria-label="LOOKS" onClick={openCatalog}>
          <ViewIcon mode="index" /><span>LOOKS</span>
        </TooltipButton>
        <div className={s.viewSwitch} role="group" aria-label="切换造型视图">
          {(["ring", "grid"] as const).map((mode) => <TooltipButton key={mode} type="button" aria-label={mode === "ring" ? "环形" : "九宫格"}
            aria-pressed={view === mode} onClick={(event) => { setPlaying(false); display(mode, active, event.detail === 0); }}>
            <ViewIcon mode={mode} /><span>{mode.toUpperCase()}</span>
          </TooltipButton>)}
        </div>
        {view === "ring" && <div className={s.dock}>
          <div className={s.caption}>
            <div className={s.playback}>
              <span>LOOK {lookNumber(active)} / {lookCount}</span>
              <TooltipButton type="button" aria-label="上一套造型" onClick={(event) => stepLook(-1, event.detail === 0)}>
                <Arrow />
              </TooltipButton>
              {!reduced && <TooltipButton type="button" aria-label={playing ? "暂停自动换款" : "播放自动换款"} onClick={() => setPlaying(!playing)}>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                  <path d={playing ? "M4 3h2.5v10H4zm5.5 0H12v10H9.5z" : "M4 2 14 8 4 14Z"} />
                </svg>
              </TooltipButton>}
              <TooltipButton type="button" aria-label="下一套造型" onClick={(event) => stepLook(1, event.detail === 0)}>
                <Arrow />
              </TooltipButton>
            </div>
            <h2 lang="en">{look.name}</h2>
          </div>
          <div className={s.pieces} aria-label="当前造型的单品">
            {look.pieces.map((piece, item) => <button className={s.piece} key={item} type="button" data-return-focus={`piece-${item}`} aria-label={`查看${piece.name}`}
              style={{ "--order": item } as CSSProperties} onClick={(event) => openLook(active, item, event.currentTarget, event.detail === 0)}>
              <PieceThumb index={active} item={item} /><span><strong>{piece.name}</strong><small lang="en">{piece.english}</small></span>
            </button>)}
          </div>
          <button type="button" aria-label="查看造型" data-return-focus="open" className={s.openLook} onClick={(event) => openLook(active, 0, event.currentTarget, event.detail === 0)}>
            <span>查看造型</span><i aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5"><path d="M12 3v18M3 12h18" /></svg></i></button>
        </div>}
      </>}
      <span className={s.sr} aria-live={playing && !reduced ? "off" : "polite"}>造型 {lookNumber(active)} {look.name}</span>
      <dialog ref={catalog} className={s.catalog} aria-label="造型目录"
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX > rect.right || event.clientX < rect.left || event.clientY > rect.bottom || event.clientY < rect.top) catalog.current?.close();
        }}>
        <header><span>LOOKS　/　VOL. 01</span><button type="button" className={s.pill} onClick={() => catalog.current?.close()}>关闭 ×</button></header>
        <ol>{looks.map((outfit, index) => <li key={outfit.name}><button type="button" aria-current={index === active}
          onClick={(event) => { catalog.current?.close(); display("ring", index, event.detail === 0); }}>
          <small>{lookNumber(index)}</small>
          <Image src={lookImage(index, true)} width={32} height={56} alt="" unoptimized />
          <strong lang="en">{outfit.name}</strong><span>{outfit.pieces.length} 件单品</span>
        </button></li>)}</ol>
        <a className={s.storyLink} href="#process" onClick={() => catalog.current?.close()}>本期设计手记<Arrow /></a>
      </dialog>
    </section>
  );
}
