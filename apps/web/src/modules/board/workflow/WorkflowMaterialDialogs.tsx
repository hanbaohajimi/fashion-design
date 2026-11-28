"use client";

import { usePersistentDraft } from "../../../components/drafts/use-persistent-draft";

import { readSwatchColors } from "@fashion/shared";
import { useEffect, useState } from "react";
import { privateFetch } from "../../auth/private-fetch";
import type { WorkflowAssetType } from "./workflow-api";
import { WorkflowDialog } from "./WorkflowDialog";
import {
  Button,
  EmptyState,
  Field,
  ImagePreview,
  Input,
  Notice,
  Select,
  Skeleton,
  Textarea,
} from "../../../components/ui";
import { PaletteExplorer } from "../../palette/PaletteExplorer";
import { CanvasPanelHeader } from "./CanvasPanelHeader";
import styles from "./workflow-material-dialogs.module.css";
import panel from "./canvas-panel.module.css";
import { EmbeddedEditor } from "./EmbeddedEditor";
import { useWorkspaceDraft, useWorkspaceDraftOwner } from "./workspace-drafts";

interface LibraryItem {
  readonly id: string;
  readonly imageUrl: string | null;
  readonly label: string;
  readonly sourceUrl?: string;
}

export function WorkflowMaterialEntry({
  type,
  initialTitle,
  initialPayload,
  busy,
  onAdd,
  onClose,
  embedded,
}: {
  readonly embedded?: boolean;
  readonly type: WorkflowAssetType;
  readonly initialTitle: string;
  readonly initialPayload?: Readonly<Record<string, unknown>>;
  readonly busy: boolean;
  readonly onAdd: (
    title: string,
    payload: Readonly<Record<string, unknown>>,
  ) => Promise<void>;
  readonly onClose: () => void;
}) {
  const owner = useWorkspaceDraftOwner();
  const [title, setTitle] = useState(initialTitle);
  const [text, setText] = useState(
    typeof initialPayload?.text === "string" ? initialPayload.text : "",
  );
  const [colors, setColors] = useState(() =>
    initialPayload
      ? readSwatchColors(initialPayload, initialTitle)
      : [{ hex: "#40536D", name: "色彩 1" }],
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [baseline, setBaseline] = useState(() =>
    JSON.stringify({
      title: initialTitle,
      text: typeof initialPayload?.text === "string" ? initialPayload.text : "",
      colors: initialPayload
        ? readSwatchColors(initialPayload, initialTitle)
        : [{ hex: "#40536D", name: "色彩 1" }],
    }),
  );
  const value = { title, text, colors };
  const signature = JSON.stringify(value);
  usePersistentDraft({
    value,
    baseline,
    objectKey: `material:${owner ?? type}`,
    restore: (draft) => {
      setTitle(draft.title);
      setText(draft.text);
      setColors(draft.colors);
    },
  });
  useWorkspaceDraft(
    "material",
    value,
    embedded === true && signature !== baseline,
    saving,
  );
  const label = embedded ? "编辑色卡" : `添加${initialTitle}`;
  return (
    <EmbeddedEditor
      embedded={embedded}
      label={label}
      className={embedded ? undefined : styles.materialDialog}
      onClose={onClose}
      returnFocusSelector="[data-material-trigger]"
    >
      <form
        className={styles.materialForm}
        onSubmit={(event) => {
          event.preventDefault();
          if (!title.trim() || busy || saving) return;
          setSaving(true);
          void onAdd(title.trim(), {
            text: text.trim(),
            ...(type === "swatch" ? { color: colors[0]?.hex, colors } : {}),
          })
            .then(() => {
              setBaseline(signature);
              setError(null);
            })
            .catch((cause: unknown) =>
              setError(cause instanceof Error ? cause.message : "素材保存失败"),
            )
            .finally(() => setSaving(false));
        }}
      >
        {!embedded ? (
          <CanvasPanelHeader
            title={label}
            closeLabel="关闭"
            onClose={onClose}
          />
        ) : null}
        <div className={styles.materialFields}>
          {embedded ? <h2>{initialTitle}</h2> : null}
          <Field label="名称">
            <Input
              autoFocus={!embedded}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              required
              value={title}
            />
          </Field>
          {type === "swatch" ? (
            <fieldset className={styles.palette}>
              <legend>
                颜色 <span>{colors.length} / 12</span>
              </legend>
              {colors.map((color, index) => (
                <div className={styles.colorRow} key={index}>
                  <input
                    aria-label={`色号 ${index + 1}`}
                    type="color"
                    value={color.hex}
                    onChange={(e) =>
                      setColors(
                        colors.map((c, i) =>
                          i === index ? { ...c, hex: e.target.value } : c,
                        ),
                      )
                    }
                  />
                  <Input
                    aria-label={`颜色名称 ${index + 1}`}
                    maxLength={48}
                    required
                    value={color.name}
                    onChange={(e) =>
                      setColors(
                        colors.map((c, i) =>
                          i === index ? { ...c, name: e.target.value } : c,
                        ),
                      )
                    }
                  />
                  <div className={styles.colorActions}>
                    <Button
                      variant="ghost"
                      size="small"
                      disabled={index === 0}
                      onClick={() => {
                        const next = [...colors];
                        const previous = next[index - 1];
                        const current = next[index];
                        if (previous && current) {
                          next[index - 1] = current;
                          next[index] = previous;
                          setColors(next);
                        }
                      }}
                    >
                      上移
                    </Button>
                    <Button
                      variant="ghost"
                      size="small"
                      disabled={colors.length === 1}
                      onClick={() =>
                        setColors(colors.filter((_, i) => i !== index))
                      }
                    >
                      删除
                    </Button>
                  </div>
                </div>
              ))}
              <Button
                className={styles.addColor}
                disabled={colors.length >= 12}
                onClick={() =>
                  setColors([
                    ...colors,
                    { hex: "#40536D", name: `色彩 ${colors.length + 1}` },
                  ])
                }
              >
                添加颜色
              </Button>
            </fieldset>
          ) : null}
          {type === "swatch" ? (
            <PaletteExplorer
              colors={colors}
              disabled={busy}
              onApply={setColors}
            />
          ) : null}
          <Field label="内容">
            <Textarea
              maxLength={4000}
              onChange={(event) => setText(event.target.value)}
              placeholder="写下设计目标、场景或参考说明…"
              rows={4}
              value={text}
            />
          </Field>
          {error ? <Notice tone="error">{error}</Notice> : null}
        </div>
        <footer className={styles.materialActions}>
          <Button
            variant="primary"
            disabled={busy}
            loading={saving}
            type="submit"
          >
            {embedded ? "保存色卡" : "加入工作流"}
          </Button>
        </footer>
      </form>
    </EmbeddedEditor>
  );
}

export function WorkflowFabricDialog({
  onAdd,
  onClose,
  onOpenLibrary,
  returnFocusSelector,
}: {
  readonly onAdd: (item: LibraryItem) => Promise<void>;
  readonly onClose: () => void;
  readonly onOpenLibrary: () => Promise<void>;
  readonly returnFocusSelector?: string | undefined;
}) {
  const label = "选择面料";
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState("all");
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState({ search: "", scope: "all" });

  function runAction(action: () => Promise<void>, fallback: string) {
    setSaving(true);
    setError(null);
    void action()
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : fallback))
      .finally(() => setSaving(false));
  }

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({
      page: String(page),
      limit: "30",
      ...query,
    });
    void privateFetch(`/api/fabrics?${params}`, {
      credentials: "include",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("资料库读取失败，请重试");
        const data = (await response.json()) as {
          items: Record<string, unknown>[];
          hasMore?: boolean;
          total?: number;
          totalPages?: number;
        };
        controller.signal.throwIfAborted();
        const next = data.items.map((item): LibraryItem => ({
          id: String(item.id),
          imageUrl:
            typeof item.mainImageUrl === "string" ? item.mainImageUrl : null,
          label: Array.isArray(item.tags) ? item.tags.join(" ") : "面料参考",
          ...(typeof item.sourceUrl === "string"
            ? { sourceUrl: item.sourceUrl }
            : {}),
        }));
        setItems((current) =>
          page === 1
            ? next
            : [
                ...current,
                ...next.filter(
                  (item) => !current.some((old) => old.id === item.id),
                ),
              ],
        );
        setHasMore(
          data.hasMore ??
            (data.total !== undefined
              ? page * 30 < data.total
              : page < (data.totalPages ?? 1)),
        );
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setLoadError(
            cause instanceof Error ? cause.message : "资料库读取失败",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [page, query, retry]);
  return (
    <WorkflowDialog
      label={label}
      onClose={onClose}
      {...(returnFocusSelector ? { returnFocusSelector } : {})}
      className={panel.picker}
    >
      <section
        aria-label={label}
        data-canvas-panel="fabrics"
        className={panel.frame}
      >
        <CanvasPanelHeader title={label} closeLabel="关闭" onClose={onClose}>
          <Button disabled={saving} onClick={() => runAction(onOpenLibrary, "面料库未能打开，请重试")}>
            完整面料库
          </Button>
        </CanvasPanelHeader>
        <div className={`${panel.body} ${styles.fabricPicker}`}>
          <form
            className={styles.fabricSearch}
            onSubmit={(event) => {
              event.preventDefault();
              setLoading(true);
              setLoadError(null);
              setItems([]);
              setPage(1);
              setQuery({ search, scope });
            }}
          >
            <Field label="搜索面料">
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </Field>
            <Field label="范围">
              <Select
                value={scope}
                onChange={(event) => setScope(event.target.value)}
              >
                <option value="all">全部面料</option>
                <option value="preset">预置面料</option>
                <option value="user">我的面料</option>
              </Select>
            </Field>
            <Button type="submit">搜索</Button>
          </form>
          {error ? <Notice tone="error">{error}</Notice> : null}
          {loadError ? (
            <Notice
              tone="error"
              action={
                <Button
                  onClick={() => {
                    setLoading(true);
                    setLoadError(null);
                    setRetry((value) => value + 1);
                  }}
                >
                  重试读取
                </Button>
              }
            >
              {loadError}
            </Notice>
          ) : null}
          {loading && !items.length ? <Skeleton label="正在读取面料" /> : null}
          {!loading && !loadError && !items.length ? (
            <EmptyState title="没有可添加的面料">
              可更换搜索词或切换范围。
            </EmptyState>
          ) : null}
          <div className={styles.fabricGrid}>
            {items.map((item) => (
              <button
                aria-label={item.label}
                disabled={saving}
                key={item.id}
                onClick={() => runAction(() => onAdd(item), "素材添加失败")}
                type="button"
              >
                <span className={styles.fabricThumb}>
                  <ImagePreview
                    alt=""
                    src={item.imageUrl ?? undefined}
                    retryable={false}
                    revealOnLoad={false}
                  />
                </span>
                <strong>{item.label}</strong>
              </button>
            ))}
          </div>
          {!loadError && hasMore ? (
            <Button
              loading={loading}
              onClick={() => {
                setLoading(true);
                setPage((value) => value + 1);
              }}
            >
              加载更多
            </Button>
          ) : !loading && !loadError && items.length > 0 ? (
            <p className={styles.end}>已全部加载</p>
          ) : null}
        </div>
      </section>
    </WorkflowDialog>
  );
}
