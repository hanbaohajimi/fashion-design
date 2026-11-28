"use client";


import { useCallback, useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { Button, IconButton } from "../../../components/ui";
import { type buildDesignProcess, type PlacedProcessNode, processNodeWidth } from "./design-process-graph";
import { WorkspaceIcon } from "./WorkspaceIcon";
import styles from "./design-process.module.css";

interface Camera { x: number; y: number; scale: number }
type NodeAction = (event: MouseEvent<HTMLButtonElement>, node: PlacedProcessNode) => void;

export function DesignProcessCanvas({ graph, onPreview, onCompare }: {
  readonly graph: ReturnType<typeof buildDesignProcess>;
  readonly onPreview: NodeAction;
  readonly onCompare: NodeAction;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const plane = useRef<HTMLDivElement>(null);
  const camera = useRef<Camera>({ x: 0, y: 0, scale: 1 });
  const fitScale = useRef(1);
  const autoFit = useRef(true);
  const drag = useRef<{ id: number; x: number; y: number; camera: Camera } | null>(null);
  const [scale, setScale] = useState(1);
  const arrowId = useId();

  const paint = useCallback((next: Camera) => {
    const surface = plane.current;
    if (!surface) return;
    camera.current = next;
    surface.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.scale})`;
    surface.style.visibility = "visible";
    setScale(next.scale);
  }, []);

  const fit = useCallback(() => {
    const element = viewport.current;
    if (!element || !element.clientWidth || !element.clientHeight) return;
    const width = element.clientWidth;
    const height = element.clientHeight;
    const padding = Math.min(88, width / 6, height / 6);
    fitScale.current = Math.min(1.1, (width - padding) / graph.width, (height - padding) / graph.height);
    autoFit.current = true;
    paint({ x: (width - graph.width * fitScale.current) / 2, y: (height - graph.height * fitScale.current) / 2, scale: fitScale.current });
  }, [graph.width, graph.height, paint]);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (autoFit.current) fit();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [fit]);

  const zoomBy = useCallback((factor: number, point?: { x: number; y: number }) => {
    const element = viewport.current;
    if (!element) return;
    const before = camera.current;
    const nextScale = Math.max(Math.min(0.15, fitScale.current), Math.min(2, before.scale * factor));
    const { x, y } = point ?? { x: element.clientWidth / 2, y: element.clientHeight / 2 };
    const ratio = nextScale / before.scale;
    autoFit.current = false;
    paint({ x: x - (x - before.x) * ratio, y: y - (y - before.y) * ratio, scale: nextScale });
  }, [paint]);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
      zoomBy(Math.exp(-Math.max(-150, Math.min(150, delta)) * 0.003), { x: event.clientX - box.left, y: event.clientY - box.top });
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [zoomBy]);

  const locate = (node: PlacedProcessNode, nextScale = camera.current.scale) => {
    const element = viewport.current;
    if (!element) return;
    autoFit.current = false;
    paint({
      x: element.clientWidth / 2 - (node.x + processNodeWidth / 2) * nextScale,
      y: element.clientHeight / 2 - (node.y + node.height / 2) * nextScale,
      scale: nextScale,
    });
  };
  const current = graph.nodes.get(graph.currentId);

  return (
    <div className={styles.canvas}>
      <div ref={viewport} className={styles.viewport} role="region" aria-label="设计过程画布" tabIndex={0}
        onPointerDown={(event) => {
          if ((event.button !== 0 && event.button !== 1) || (event.target as Element).closest("button")) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, camera: camera.current };
          event.currentTarget.dataset.panning = "true";
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (start?.id !== event.pointerId) return;
          autoFit.current = false;
          paint({ x: start.camera.x + event.clientX - start.x, y: start.camera.y + event.clientY - start.y, scale: start.camera.scale });
        }}
        onLostPointerCapture={(event) => {
          drag.current = null;
          delete event.currentTarget.dataset.panning;
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
          const delta = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[event.key];
          if (delta) {
            event.preventDefault();
            autoFit.current = false;
            paint({ ...camera.current, x: camera.current.x + (delta[0] ?? 0), y: camera.current.y + (delta[1] ?? 0) });
          } else if (event.key === "+" || event.key === "=" || event.key === "-") {
            event.preventDefault();
            zoomBy(event.key === "-" ? 1 / 1.25 : 1.25);
          } else if (event.key.toLowerCase() === "f") {
            event.preventDefault();
            fit();
          }
        }}
        onFocusCapture={(event) => {
          if (!event.target.matches(":focus-visible")) return;
          const card = event.target.closest<HTMLElement>("[data-process-node]");
          const node = card?.dataset.processNode && graph.nodes.get(card.dataset.processNode);
          if (!card || !node) return;
          const box = event.target.getBoundingClientRect();
          const clip = event.currentTarget.getBoundingClientRect();
          if (box.right <= clip.left || box.bottom <= clip.top || box.left >= clip.right || box.top >= clip.bottom) locate(node);
        }}>
        <div ref={plane} className={styles.plane} style={{ width: graph.width, height: graph.height }}>
          <svg className={styles.edges} width={graph.width} height={graph.height} aria-hidden="true">
            <defs><marker id={arrowId} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M0 0 7 3.5 0 7Z" fill="context-stroke" />
            </marker></defs>
            {graph.edges.map((edge) => {
              const from = graph.nodes.get(edge.from);
              const to = graph.nodes.get(edge.to);
              if (!from || !to) return null;
              const x = from.x + processNodeWidth;
              const y = from.y + from.height / 2;
              const endX = to.x - 4;
              const endY = to.y + to.height / 2;
              const handle = Math.max(25, (endX - x) * 0.45);
              return <path key={JSON.stringify([edge.from, edge.to])}
                data-path={!edge.grouped && graph.highlighted.has(edge.from) && graph.highlighted.has(edge.to)}
                data-grouped={edge.grouped || undefined}
                markerEnd={edge.grouped ? undefined : `url(#${arrowId})`}
                d={`M${x},${y} C${x + handle},${y} ${endX - handle},${endY} ${endX},${endY}`} />;
            })}
          </svg>
          {[...graph.nodes.values()].map((node) => {
            const isCurrent = node.id === graph.currentId;
            return <div key={node.id} data-process-node={node.id} data-kind={node.kind} data-path={graph.highlighted.has(node.id)}
              data-current={isCurrent || undefined} className={styles.node}
              style={{ left: node.x, top: node.y, width: processNodeWidth, height: node.height }}>
              {node.image ? <>
                <button className={styles.imageNode} type="button" aria-current={isCurrent || undefined}
                  aria-label={`查看${isCurrent ? "当前图片" : node.title}`} onClick={(event) => onPreview(event, node)}>
                  <span className={styles.thumbnail}>
                    <WorkspaceIcon name={node.kind === "source" ? "reference" : "image"} />
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img alt="" src={node.image.thumbnail} loading="lazy" decoding="async" onError={(event) => { event.currentTarget.hidden = true; }} />
                  </span>
                  <span className={styles.nodeTitle}>{node.title}</span>
                </button>
                {isCurrent ? <span className={styles.current}>当前图片</span> : node.image.versionId ?
                  <button className={styles.compare} type="button" aria-label={`${node.title}与当前图对比`} onClick={(event) => onCompare(event, node)}>
                    <WorkspaceIcon name="compare" />与当前图对比
                  </button> : null}
              </> : <>
                <span className={styles.nodeTitle} title={node.title}>{node.title}</span>
                {node.detail ? <span className={styles.nodeDetail} title={node.detail}>{node.detail}</span> : null}
                {node.colors?.length ? <span className={styles.swatches} aria-label={node.colors.join("、")}>
                  {node.colors.slice(0, 8).map((color, index) => <span key={index} style={{ backgroundColor: color }} title={color} />)}
                </span> : null}
              </>}
            </div>;
          })}
        </div>
      </div>
      <div className={styles.tools} role="group" aria-label="画布视野">
        <IconButton label="缩小画布" onClick={() => zoomBy(1 / 1.25)}><WorkspaceIcon name="minimize" /></IconButton>
        <output aria-label="画布缩放比例">{Math.round(scale * 100)}%</output>
        <IconButton label="放大画布" onClick={() => zoomBy(1.25)}><WorkspaceIcon name="add" /></IconButton>
        <span className={styles.divider} aria-hidden="true" />
        <Button onClick={fit}><WorkspaceIcon name="expand" />查看全图</Button>
        {current ? <Button onClick={() => locate(current, Math.max(camera.current.scale, 1))}><WorkspaceIcon name="frame" />定位当前图片</Button> : null}
      </div>
    </div>
  );
}
