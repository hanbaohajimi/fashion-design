"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { FabricSpecs } from "./fabric-filters";
import styles from "./fabrics.module.css";
import { Button, Dialog } from "../../components/ui";
import toolbar from "../../components/library-toolbar.module.css";
import { FabricToolIcon } from "./FabricToolIcon";

const EMPTY = { category: "", fiber: "", supplier: "", minWeightGsm: "", maxWeightGsm: "" };
const FIELDS = [
  { key: "category", label: "面料分类", placeholder: "完整分类名称" },
  { key: "fiber", label: "成分", placeholder: "例如：棉" },
  { key: "supplier", label: "供应商", placeholder: "供应商名称" },
  { key: "minWeightGsm", label: "最低克重（g/m²）", placeholder: "不限" },
  { key: "maxWeightGsm", label: "最高克重（g/m²）", placeholder: "不限" },
] as const;
type WeightField = "minWeightGsm" | "maxWeightGsm";
type RangeError = { field: WeightField; message: string };
function toFields(query: FabricSpecs) {
  const input = { ...EMPTY };
  for (const { key } of FIELDS) input[key] = String(query[key] ?? "");
  return input;
}

export function FabricStructuredFilters({ activeQuery, onApply }: { readonly activeQuery: FabricSpecs; readonly onApply: (query: FabricSpecs) => void }) {
  const signature = JSON.stringify(activeQuery);
  const [baseline, setBaseline] = useState(signature);
  const [values, setValues] = useState(() => toFields(activeQuery));
  const [error, setError] = useState<RangeError | null>(null);
  const errorId = useId();
  if (baseline !== signature) {
    setBaseline(signature);
    setValues(toFields(activeQuery));
    setError(null);
  }
  const [mobile, setMobile] = useState(false);
  const [open, setOpen] = useState(false);
  const disclosure = useRef<HTMLDetailsElement>(null);
  const sheetTrigger = useRef<HTMLButtonElement>(null);
  const focusTrigger = () => (disclosure.current?.querySelector("summary") ?? sheetTrigger.current)?.focus();
  const closeDisclosure = () => {
    if (!disclosure.current) return;
    disclosure.current.open = false;
    focusTrigger();
  };
  const applied = FIELDS.filter(({ key }) => activeQuery[key] !== undefined);
  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 767px)");
    if (!media) return;
    const update = () => { setMobile(media.matches); setOpen(false); };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const clear = () => {
    setValues(EMPTY); setError(null); onApply({});
  };
  const form = <form className={styles.structuredFilters} aria-label="按面料规格筛选" onSubmit={(event) => {
    event.preventDefault();
    const invalid = (field: WeightField, message: string) => {
      setError({ field, message });
      event.currentTarget.querySelector<HTMLInputElement>(`[name="${field}"]`)?.focus();
    };
    const min = values.minWeightGsm.trim() ? Number(values.minWeightGsm) : undefined;
    const max = values.maxWeightGsm.trim() ? Number(values.maxWeightGsm) : undefined;
    if (min !== undefined && (!Number.isFinite(min) || min < 0 || min > 10_000))
      return invalid("minWeightGsm", "最低克重需在 0 至 10000 g/m² 之间");
    if (max !== undefined && (!Number.isFinite(max) || max <= 0 || max > 10_000))
      return invalid("maxWeightGsm", "最高克重需大于 0 且不超过 10000 g/m²");
    if (min !== undefined && max !== undefined && min > max)
      return invalid("maxWeightGsm", "最低克重不能大于最高克重");
    const query: Record<string, string | number> = {};
    for (const key of ["category", "fiber", "supplier"] as const) if (values[key].trim()) query[key] = values[key].trim();
    if (min !== undefined) query.minWeightGsm = min;
    if (max !== undefined) query.maxWeightGsm = max;
    setError(null); onApply(query); setOpen(false);
    closeDisclosure();
  }}>
    {FIELDS.map(({ key, label, placeholder }) => <label key={key}>
      <span>{label}</span>
      <input type={key.includes("Weight") ? "number" : "text"} name={key}
        min={key.includes("Weight") ? 0 : undefined} max={key.includes("Weight") ? 10_000 : undefined}
        step={key.includes("Weight") ? "any" : undefined} maxLength={key === "supplier" ? 160 : key === "category" ? 80 : 60}
        aria-invalid={error?.field === key || undefined}
        aria-describedby={error?.field === key ? errorId : undefined}
        placeholder={placeholder} value={values[key]}
        onChange={(event) => {
          if (key.includes("Weight")) setError(null);
          setValues({ ...values, [key]: event.currentTarget.value });
        }} />
    </label>)}
    <div className={styles.filterActions}>
      <Button variant="primary" type="submit">应用筛选</Button>
      <Button onClick={clear}>重置</Button>
      {mobile ? <Button onClick={() => setOpen(false)}>取消</Button> : null}
    </div>
    {error ? <p id={errorId} role="alert" className={styles.filterError}>{error.message}</p> : null}
  </form>;
  return <>
    <div className={styles.filterChips} role="group" aria-label="已启用的规格筛选">
      {applied.map(({ key, label }) => <Button key={key} size="small" data-filter-chip
        aria-label={`移除${label}筛选`} onClick={(event) => {
        const item = event.currentTarget;
        const next = item.nextElementSibling?.hasAttribute("data-filter-chip") ? item.nextElementSibling : item.previousElementSibling;
        if (next instanceof HTMLElement) next.focus();
        else focusTrigger();
        const query = Object.fromEntries(Object.entries(activeQuery).filter(([name]) => name !== key));
        setValues((current) => ({ ...current, [key]: "" })); onApply(query);
      }}><span>{label}：{activeQuery[key]}</span><span aria-hidden="true">×</span></Button>)}
      {applied.length ? <Button variant="ghost" onClick={() => { clear(); focusTrigger(); }}>清空筛选</Button> : null}
    </div>
    {mobile ? <>
      <Button ref={sheetTrigger} data-fabric-filter-trigger data-guide="fabrics-filters" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setValues(toFields(activeQuery)); setOpen(true); }}>
        规格筛选{applied.length ? ` ${applied.length} 项已启用` : ""}
      </Button>
      <Dialog open={open} variant="sheet" label="面料规格筛选" onClose={() => setOpen(false)}
        onAfterClose={() => setError(null)} returnFocusSelector="[data-fabric-filter-trigger]"
        className={styles.filterSheet}>
        <div data-sheet-handle className={styles.filterHandle} aria-hidden="true"><span /></div>
        <header className={styles.filterSheetHeader}><h2>规格筛选</h2><Button onClick={() => setOpen(false)} aria-label="关闭规格筛选" title="关闭规格筛选">×</Button></header>
        {form}
      </Dialog>
    </> : <details ref={disclosure} className={styles.specDisclosure} onKeyDown={event => {
      if (event.key !== "Escape" || !event.currentTarget.open || event.defaultPrevented ||
          event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      setValues(toFields(activeQuery));
      setError(null);
      closeDisclosure();
    }}>
      <summary className={toolbar.action} data-fabric-filter-trigger data-guide="fabrics-filters">
        <FabricToolIcon name="filter" />
        规格筛选{applied.length ? ` ${applied.length} 项已启用` : ""}
      </summary>
      {form}
    </details>}
  </>;
}
