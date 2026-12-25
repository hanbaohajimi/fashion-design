"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Dialog, DialogHeading, ImagePreview, Switch } from "../../components/ui";
import { PicturePreview, type PreviewPicture } from "../../components/interactions/picture-preview";
import { userFacingError } from "../../components/user-facing-error";
import { FABRIC_DETAIL_FIELDS, readFabricDetail } from "./FabricDetailsEditor";
import { fetchFabric } from "./fabric-api";
import { FabricSwatch } from "./FabricSwatch";
import { FabricToolIcon } from "./FabricToolIcon";
import type { Fabric } from "./fabric-types";
import styles from "./fabric-comparison.module.css";
import { TooltipButton } from "../../components/WarmTooltip";

export const MAX_COMPARED_FABRICS = 3;
export const fabricComparisonName = (fabric: Fabric) => fabric.details?.name || fabric.tags.join("、") || "未命名面料";
type DetailRead = { fabric: Fabric; error?: never } | { fabric?: never; error: string };

export function FabricComparison({ fabrics, onRemove, onAdd, addingId, addFeedback }: {
  fabrics: readonly Fabric[];
  onRemove: (id: string) => void;
  onAdd?: ((fabric: Fabric) => void) | undefined;
  addingId?: string | null;
  addFeedback?: { id: string; error: string | null } | null;
}) {
  const [open, setOpen] = useState(false);
  const [differencesOnly, setDifferencesOnly] = useState(false);
  const [preview, setPreview] = useState<{ pictures: PreviewPicture[]; index: number; origin: HTMLButtonElement; keyboard: boolean } | null>(null);
  const [details, setDetails] = useState<ReadonlyMap<string, DetailRead>>(new Map());
  const requests = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const active = requests.current;
    return () => { for (const controller of active.values()) controller.abort(); };
  }, []);
  const tray = useRef<HTMLElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const columns = fabrics.map(selected => {
    const read = details.get(selected.id);
    return { id: selected.id, name: fabricComparisonName(read?.fabric ?? selected), record: read?.fabric, error: read?.error };
  });
  const rows = FABRIC_DETAIL_FIELDS.filter(field => field.key !== "name").map(field => ({
    ...field, cells: columns.map(({ id, record }) => {
      const value = readFabricDetail(record?.details, field.key);
      const text = value && field.key === "price"
        ? `${value.text} ${record?.details?.currency || "币种未填写"} / ${record?.details?.unit || "单位未填写"}`
        : value?.text;
      return { id, value, text, empty: record ? "未填写" : "尚未核实" };
    }),
  })).filter(row => row.cells.some(cell => cell.value));
  const verified = columns.length >= 2 && columns.every(column => column.record);
  // A different source or a missing value matters even if the numbers match.
  const shownRows = differencesOnly && verified ? rows.filter(({ cells }) => {
    const first = cells[0];
    return cells.some(cell => cell.text !== first?.text || cell.value?.source !== first?.value?.source);
  }) : rows;
  async function load(id: string) {
    requests.current.get(id)?.abort();
    const controller = new AbortController();
    requests.current.set(id, controller);
    setDetails(current => {
      if (!current.has(id)) return current;
      const next = new Map(current); next.delete(id); return next;
    });
    let read: DetailRead;
    try {
      const fabric = await fetchFabric(id, controller.signal);
      if (fabric.id !== id) throw new Error("面料档案与所选样布不匹配。");
      read = { fabric };
    } catch (cause) {
      read = { error: userFacingError(cause, "暂时无法读取这款面料。") };
    }
    if (controller.signal.aborted) return;
    requests.current.delete(id);
    setDetails(current => new Map(current).set(id, read));
  }
  const openComparison = () => {
    setDetails(new Map());
    setDifferencesOnly(false);
    setOpen(true);
    for (const fabric of fabrics) void load(fabric.id);
  };
  const closeComparison = () => {
    for (const controller of requests.current.values()) controller.abort();
    requests.current.clear();
    setOpen(false);
  };
  const remove = (id: string, index: number) => {
    const buttons = tray.current?.querySelectorAll<HTMLButtonElement>("[data-remove-fabric]");
    const next = buttons?.[index + 1] ?? buttons?.[index - 1] ?? document.querySelector<HTMLElement>("[data-fabric-compare-mode]");
    next?.focus({ preventScroll: true });
    onRemove(id);
  };
  return <>
    <section ref={tray} className={styles.tray} aria-label="面料对比选择">
      <span className={styles.count} role="status">{fabrics.length ? `已选 ${fabrics.length} / ${MAX_COMPARED_FABRICS} 款` : "选择 2–3 款面料"}</span>
      <div className={styles.picks}>
        {fabrics.map((fabric, index) => <button type="button" key={fabric.id} data-remove-fabric
          aria-label={`移出对比：${fabricComparisonName(fabric)}`}
          onClick={() => remove(fabric.id, index)}>
          <FabricSwatch fabric={fabric} />
          <span className={styles.pickLabel}>{fabricComparisonName(fabric)}</span>
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none"
            stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <path d="m4 4 8 8m0-8-8 8" />
          </svg>
        </button>)}
      </div>
      <Button data-open-fabric-comparison variant="primary" disabled={fabrics.length < 2}
        onClick={openComparison}><FabricToolIcon name="compare" />查看对比</Button>
    </section>
    <Dialog open={open} label="面料对比" className={`${styles.dialog} ${fabrics.length === 2 ? styles.pair : ""}`}
      onClose={closeComparison} returnFocusSelector="[data-open-fabric-comparison]">
      <DialogHeading title="面料对比" icon={<FabricToolIcon name="compare" />} onClose={closeComparison} />
      <div className={styles.scroll} tabIndex={0} role="region" aria-label="并排查看面料图片和规格">
        <table ref={table} className={styles.table} data-columns={fabrics.length} aria-label="面料规格对比">
          <thead><tr>
            <th scope="col" aria-label="对比项目">
              {verified && rows.length > 0 ? (
                <Switch label="仅看差异" checked={differencesOnly} onCheckedChange={setDifferencesOnly} />
              ) : "对比项目"}
            </th>
            {columns.map(column => <th scope="col" key={column.id}>
              <span className={styles.columnName} title={column.name}>{column.name}</span>
            </th>)}
          </tr></thead>
          <tbody>
            <tr><th scope="row">面料图片</th>{columns.map(({ id, name, record, error }) => <td key={id}>
              {record ? <TooltipButton type="button" className={styles.sample} data-fabric-image={id}
                aria-label={`放大查看：${name}`} title="放大查看面料纹理"
                onClick={event => {
                  const pictures = columns.flatMap(column => column.record
                    ? [{ id: column.id, name: column.name, src: column.record.mainImageUrl }] : []);
                  setPreview({ pictures, index: pictures.findIndex(picture => picture.id === id),
                    origin: event.currentTarget, keyboard: event.detail === 0 });
                }}>
                <ImagePreview alt={name} src={record.mainImageUrl}
                  fit="contain" retryable={false} revealOnLoad={false} />
                <span className={styles.zoomMark} aria-hidden="true"><svg viewBox="0 0 20 20" width="16" height="16"
                  fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                  <circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4 4M6 8.5h5M8.5 6v5"/>
                </svg></span>
              </TooltipButton> : <div className={styles.readState}>
                {error ? <><span role="alert">{error}</span><Button size="small"
                  aria-label={`重新读取：${name}`} onClick={() => void load(id)}>重新读取</Button></>
                  : <span role="status">正在读取档案…</span>}
              </div>}
            </td>)}</tr>
            {onAdd && <tr><th scope="row">当前项目</th>{columns.map(({ id, name, record }) => <td key={id}>
              {record ? <>
                <Button size="small" disabled={Boolean(addingId)} loading={addingId === id}
                  aria-label={`将${name}加入当前项目`} onClick={() => onAdd(record)}>加入当前项目</Button>
                {addFeedback?.id === id && <small role={addFeedback.error ? "alert" : "status"}>
                  {addFeedback.error ?? "已加入当前项目"}
                </small>}
              </> : <span className={styles.missing}>尚未核实</span>}
            </td>)}</tr>}
            {shownRows.map(row => <tr key={row.key}><th scope="row">{row.label}</th>
              {row.cells.map(({ id, value: cell, text, empty }) => <td key={id}>
                {cell ? <>{text}{cell.source && <small>{cell.source}</small>}</> : <span className={styles.missing}>{empty}</span>}
              </td>)}
            </tr>)}
            {rows.length > 0 && !shownRows.length && <tr>
              <th scope="row">规格资料</th>
              <td colSpan={columns.length} className={styles.missing}><span role="status">已填写的规格和来源相同。</span></td>
            </tr>}
            {!rows.length && <tr><th scope="row">规格资料</th>{columns.map(column => <td className={styles.missing} key={column.id}>
              {column.record ? "未填写" : "尚未核实"}
            </td>)}</tr>}
          </tbody>
        </table>
      </div>
    </Dialog>
    {preview && <PicturePreview pictures={preview.pictures} initialIndex={preview.index} sourceElement={preview.origin} keyboardOpened={preview.keyboard}
      getSourceElement={id => table.current?.querySelector<HTMLElement>(`[data-fabric-image="${CSS.escape(id)}"]`) ?? null}
      onClose={() => setPreview(null)} />}
  </>;
}
