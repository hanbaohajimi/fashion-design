"use client";

import {
  skipToken,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  FittingImageView,
  FittingProjectImage,
  WardrobeCategory,
} from "@fashion/shared";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { SearchField } from "../../../components/SearchField";
import {
  Button,
  ChoiceSelect,
  Dialog,
  DialogFooter,
  DialogHeading,
  Field,
  ImagePreview,
  Input,
  Notice,
  SegmentedControl,
  Skeleton,
} from "../../../components/ui";
import { userFacingError } from "../../../components/user-facing-error";
import { FittingIcon } from "./FittingIcon";
import { fittingRoomApi, uploadFittingReference } from "./fitting-room-api";
import {
  fittingCategories,
  type FittingRoomSource,
} from "./fitting-room-state";
import picker from "./fitting-picker.module.css";

const sources = [
  {
    value: "asset",
    label: "设计图片",
    icon: <FittingIcon name="photo" size={17} />,
  },
  {
    value: "file",
    label: "已上传图片",
    icon: <FittingIcon name="upload" size={17} />,
  },
  {
    value: "runway",
    label: "服装秀",
    icon: <FittingIcon name="runway" size={17} />,
  },
] as const;
const emptySources = {
  asset: "项目里还没有设计图片",
  file: "项目里还没有上传图片",
  runway: "暂无可选的服装秀图片",
} as const;
const categoryOptions = Object.entries(fittingCategories).map(
  ([value, label]) => ({ value, label }),
);
const initialRegion = { x: 0, y: 0, width: 1, height: 1 };
export type CropRegion = typeof initialRegion;

export function FittingMediaPicker({
  accountId,
  projectId,
  usage,
  initial,
  busy,
  onClose,
  onGarment,
  onModel,
}: {
  accountId: string;
  projectId: string;
  usage: "garment" | "model";
  initial?: FittingRoomSource | undefined;
  busy: boolean;
  onClose: () => void;
  onGarment: (
    source: FittingProjectImage,
    name: string,
    category: WardrobeCategory,
    region?: CropRegion,
  ) => Promise<void>;
  onModel: (source: FittingProjectImage) => Promise<void>;
}) {
  const [kind, setKind] = useState<FittingProjectImage["kind"]>(
    initial?.kind ?? "asset",
  );
  const [picked, setPicked] = useState<FittingImageView | null>(null);
  const [ignored, setIgnored] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const browser = useRef<HTMLDivElement>(null);
  const previousImage = useRef<{ id: string; scrollTop: number } | null>(null);
  const moreFocus = useRef<{ count: number; trigger: HTMLButtonElement } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  const sourceBar = useRef<HTMLDivElement>(null);
  const returningToSources = useRef(false);
  const client = useQueryClient();
  useEffect(() => () => upload.current?.abort(), []);
  const preselected = useQuery({
    queryKey: ["fitting-source", accountId, projectId, initial],
    enabled: Boolean(initial) && !ignored,
    queryFn: initial
      ? ({ signal }) => fittingRoomApi.image(projectId, initial, signal)
      : skipToken,
  });
  const selected = picked ?? (ignored ? null : preselected.data);
  useLayoutEffect(() => {
    if (!selected && returningToSources.current) {
      returningToSources.current = false;
      const origin = previousImage.current;
      previousImage.current = null;
      if (origin && browser.current) {
        const button = Array.from(browser.current.querySelectorAll<HTMLButtonElement>("[data-fitting-image]"))
          .find(node => node.dataset.fittingImage === origin.id);
        if (button) {
          browser.current.scrollTop = origin.scrollTop;
          button.focus({ preventScroll: true });
          return;
        }
      }
      sourceBar.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    }
  }, [selected]);
  const images = useInfiniteQuery({
    queryKey: ["fitting-materials", accountId, projectId, kind, usage],
    enabled: !selected,
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) =>
      fittingRoomApi.images(
        projectId,
        kind,
        usage,
        signal,
        pageParam || undefined,
      ),
    getNextPageParam: (last, _pages, _lastParam, cursors) =>
      last.nextCursor && !cursors.includes(last.nextCursor) ? last.nextCursor : undefined,
  });
  const entries = useMemo(() => [...new Map(images.data?.pages.flatMap(page =>
    page.items.map(item => [item.id, item] as const))).values()], [images.data]);
  const query = search.trim().toLowerCase();
  const matches = query ? entries.filter(item => item.name.toLowerCase().includes(query)) : entries;
  useLayoutEffect(() => {
    if (browser.current) browser.current.scrollTop = 0;
    moreFocus.current = null;
  }, [kind, query]);
  useLayoutEffect(() => {
    const origin = moreFocus.current;
    if (!origin || images.isFetching || selected || !browser.current) return;
    moreFocus.current = null;
    if (document.activeElement !== origin.trigger && document.activeElement !== document.body) return;
    const next = browser.current.querySelectorAll<HTMLButtonElement>("[data-fitting-image]")[origin.count];
    (next ?? browser.current.querySelector<HTMLButtonElement>("[data-load-more]") ?? searchInput.current)?.focus();
  }, [images.isFetching, matches.length, selected]);
  function loadMore(button: HTMLButtonElement, keyboard: boolean) {
    if (images.isFetching || uploading || busy) return;
    moreFocus.current = keyboard ? { count: matches.length, trigger: button } : null;
    void images.fetchNextPage({ cancelRefetch: false });
  }
  const heading = usage === "model" ? "从项目选模特图" : "加入试衣间";
  async function pickFile(file: File) {
    if (upload.current || busy) return;
    const controller = new AbortController();
    upload.current = controller;
    setUploading(true);
    setIgnored(true);
    setUploadError(null);
    try {
      const source = await uploadFittingReference(
        projectId,
        file,
        "file",
        controller.signal,
      );
      void client.invalidateQueries({
        queryKey: ["fitting-materials", accountId, projectId],
      });
      const image = await fittingRoomApi.image(
        projectId,
        source,
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setSearch("");
        setKind("file");
        setPicked(image);
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setUploadError(userFacingError(error, "上传失败，可以重新选择图片。"));
    } finally {
      if (!controller.signal.aborted) setUploading(false);
      upload.current = null;
    }
  }
  const empty = images.isSuccess && !entries.length;
  const uploadButton = (
    <Button
      size={empty ? "default" : "small"}
      variant={empty ? "primary" : "secondary"}
      disabled={uploading || busy}
      loading={uploading}
      onClick={() => input.current?.click()}
    >
      <FittingIcon name="upload" size={16} />
      {uploading ? "正在上传" : "上传图片"}
    </Button>
  );
  return (
    <Dialog
      label={heading}
      busy={busy}
      onClose={() => {
        if (!busy) onClose();
      }}
      className={picker.dialog}
    >
      {selected ? (
        <ImageSelection
          key={selected.kind + selected.id}
          image={selected}
          usage={usage}
          busy={busy}
          onClose={onClose}
          onBack={() => {
            returningToSources.current = true;
            setPicked(null);
            setIgnored(true);
          }}
          onGarment={onGarment}
          onModel={onModel}
        />
      ) : (
        <>
          <DialogHeading
            title={heading}
            icon={
              <FittingIcon
                name={usage === "model" ? "photo" : "hanger"}
                size={26}
              />
            }
            onClose={onClose}
          />
          <div className={picker.controls}>
            <div ref={sourceBar} className={picker.sources}>
              <SegmentedControl
                value={kind}
                options={sources}
                disabled={uploading}
                onChange={(next) => {
                  setKind(next);
                  setIgnored(true);
                  setSearch("");
                  setUploadError(null);
                }}
                label="项目图片来源"
              />
            </div>
            {(entries.length > 0 || images.isError) && (
              <div className={picker.libraryTools}>
                {entries.length > 0 && <>
                  <SearchField
                    ref={searchInput}
                    value={search}
                    placeholder="搜索已加载的图片"
                    aria-label="搜索已加载的图片"
                    disabled={uploading}
                    onChange={event => setSearch(event.target.value)}
                    onClear={() => { setSearch(""); searchInput.current?.focus(); }}
                    onKeyDown={event => {
                      if (event.key !== "ArrowDown" || event.nativeEvent.isComposing || !matches.length) return;
                      event.preventDefault();
                      browser.current?.querySelector<HTMLButtonElement>("[data-fitting-image]")?.focus();
                    }}
                  />
                  <span role="status">{query ? `匹配 ${matches.length} 张` : `已加载 ${entries.length} 张`}</span>
                </>}
                {uploadButton}
              </div>
            )}
            <input
              ref={input}
              hidden
              aria-label="上传项目参考图文件"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void pickFile(file);
              }}
            />
          </div>
          <div ref={browser} className={picker.browser}>
            {initial && !ignored && preselected.isPending && (
              <Skeleton label="正在读取所选图片" />
            )}
            {preselected.isError && !ignored && (
              <Notice tone="warning">原选图暂不可用，请从项目重新选择。</Notice>
            )}
            {uploadError && <Notice tone="error">{uploadError}</Notice>}
            {images.isPending && (
              <div className={picker.gallery} aria-busy="true">
                {[0, 1, 2].map((n) => (
                  <Skeleton key={n} label="正在读取项目图片" />
                ))}
              </div>
            )}
            {empty && (
              <div className={picker.empty}>
                <span className={picker.emptyIcon}>
                  <FittingIcon
                    name={kind === "runway" ? "runway" : "photo"}
                    size={30}
                  />
                </span>
                <h3>{emptySources[kind]}</h3>
                <p>JPEG、PNG 或 WebP，单张上限 10 MB。</p>
                {uploadButton}
              </div>
            )}
            {entries.length > 0 && !matches.length && (
              <div className={picker.empty}>
                <h3>已加载的图片中没有匹配项</h3>
                <p>{images.hasNextPage ? "可继续加载更多图片，或调整搜索词。" : "请检查图片名称或更换来源。"}</p>
                <Button onClick={() => { setSearch(""); searchInput.current?.focus(); }}>查看全部已加载图片</Button>
              </div>
            )}
            {matches.length > 0 && (
              <div className={picker.gallery}>
                {matches.map((image) => (
                  <button
                    type="button"
                    key={image.kind + image.id}
                    className={picker.card}
                    data-fitting-image={image.id}
                    aria-label={image.name}
                    disabled={uploading}
                    onClick={() => {
                      previousImage.current = { id: image.id, scrollTop: browser.current?.scrollTop ?? 0 };
                      setPicked(image);
                    }}
                  >
                    <span className={picker.thumb}>
                      <ImagePreview
                        src={image.thumbnailUrl}
                        alt=""
                        retryable={false}
                        revealOnLoad={false}
                      />
                    </span>
                    <span>{image.name}</span>
                  </button>
                ))}
              </div>
            )}
            {images.isError && (
              <Notice tone="error" action={
                <Button data-load-more disabled={images.isFetching || uploading}
                  onClick={event => {
                    if (images.isFetchNextPageError) loadMore(event.currentTarget, event.detail === 0);
                    else void images.refetch();
                  }}>{images.isFetchNextPageError ? "重试加载更多" : "重试"}</Button>
              }>
                {userFacingError(images.error, "项目图片读取失败")}
              </Notice>
            )}
            {images.hasNextPage && !images.isFetchNextPageError && (
              <Button
                data-load-more
                loading={images.isFetchingNextPage}
                disabled={uploading || images.isFetching}
                onClick={event => loadMore(event.currentTarget, event.detail === 0)}
              >
                加载更多图片
              </Button>
            )}
          </div>
        </>
      )}
    </Dialog>
  );
}

function ImageSelection({
  image,
  usage,
  busy,
  onBack,
  onClose,
  onGarment,
  onModel,
}: {
  image: FittingImageView;
  usage: "garment" | "model";
  busy: boolean;
  onBack: () => void;
  onClose: () => void;
  onGarment: (
    source: FittingProjectImage,
    name: string,
    category: WardrobeCategory,
    region?: CropRegion,
  ) => Promise<void>;
  onModel: (source: FittingProjectImage) => Promise<void>;
}) {
  const [name, setName] = useState(
    usage === "garment" && image.name === "项目图片"
      ? ""
      : image.name.slice(0, 120),
  );
  const [category, setCategory] = useState<WardrobeCategory>("top");
  const [cropping, setCropping] = useState(false);
  const [region, setRegion] = useState<CropRegion>(initialRegion);
  const [error, setError] = useState<string | null>(null);
  const firstField = useRef<HTMLInputElement>(null);
  const modelName = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    (firstField.current ?? modelName.current)?.focus({ preventScroll: true });
  }, []);
  const validRegion = region.width > 0 && region.height > 0;
  const source = { kind: image.kind, id: image.id };
  async function confirm() {
    setError(null);
    try {
      if (usage === "model") await onModel(source);
      else
        await onGarment(
          source,
          name.trim(),
          category,
          cropping ? region : undefined,
        );
    } catch (cause) {
      setError(userFacingError(cause, "图片未能加入试衣间，请重试。"));
    }
  }
  return (
    <>
      <DialogHeading
        title={usage === "model" ? "确认试衣模特" : "确认单品"}
        onClose={onClose}
        busy={busy}
        icon={
          <FittingIcon
            name={usage === "model" ? "photo" : "hanger"}
            size={26}
          />
        }
      />
      <div className={picker.selection}>
        <div className={picker.previewColumn}>
          {cropping ? (
            <CropImage image={image.url} region={region} busy={busy} onChange={setRegion} />
          ) : (
            <div className={picker.preview}>
              <ImagePreview
                src={image.url}
                alt={image.name}
                revealOnLoad={false}
              />
            </div>
          )}
        </div>
        <div className={picker.properties}>
          {usage === "garment" ? (
            <>
              <Field label="单品名称">
                <Input
                  ref={firstField}
                  value={name}
                  maxLength={120}
                  onChange={(event) => setName(event.target.value)}
                  disabled={busy}
                />
              </Field>
              <Field label="品类">
                <ChoiceSelect
                  compact
                  value={category}
                  options={categoryOptions}
                  onValueChange={(value) =>
                    setCategory(value as WardrobeCategory)
                  }
                  disabled={busy}
                />
              </Field>
              <div className={picker.cropAction}>
                <Button
                  variant="secondary"
                  size="small"
                  disabled={busy}
                  aria-pressed={cropping}
                  onClick={() => {
                    setCropping(!cropping);
                    setRegion(initialRegion);
                  }}
                >
                  <FittingIcon name="crop" size={16} />
                  {cropping ? "使用整张图片" : "框选图中单品"}
                </Button>
                {cropping && <p>拖动或输入百分比调整选区。</p>}
                {cropping && !validRegion && <p role="alert">选区的宽度和高度都要大于 0。</p>}
              </div>
            </>
          ) : (
            <h3 ref={modelName} tabIndex={-1}>{image.name}</h3>
          )}
          {error && <Notice tone="error">{error}</Notice>}
        </div>
      </div>
      <DialogFooter>
        <Button onClick={onBack} disabled={busy}>
          重新选图
        </Button>
        <Button
          loading={busy}
          disabled={
            busy ||
            (usage === "garment" &&
              (!name.trim() || (cropping && !validRegion)))
          }
          variant="primary"
          onClick={() => void confirm()}
        >
          {usage === "model" ? "使用这张模特图" : "加入试衣间"}
        </Button>
      </DialogFooter>
    </>
  );
}

function CropImage({
  image,
  region,
  busy,
  onChange,
}: {
  image: string;
  region: CropRegion;
  busy: boolean;
  onChange: (region: CropRegion) => void;
}) {
  const drag = useRef<{ id: number; x: number; y: number; clientX: number; clientY: number; node: HTMLDivElement } | null>(null);
  const [preview, setPreview] = useState<CropRegion | null>(null);
  const displayed = preview ?? region;
  function finish() {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    setPreview(null);
    if (active.node.hasPointerCapture(active.id)) active.node.releasePointerCapture(active.id);
  }
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      finish();
    }
    window.addEventListener("blur", finish);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("blur", finish);
      window.removeEventListener("keydown", escape, true);
    };
  }, []);
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number) => Math.max(0, Math.min(1, value));
    return {
      x: clamp((event.clientX - rect.left) / rect.width),
      y: clamp((event.clientY - rect.top) / rect.height),
    };
  };
  const selection = (event: PointerEvent<HTMLDivElement>): CropRegion | null => {
    const start = drag.current;
    if (!start || Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 3) return null;
    const end = point(event);
    const width = Math.abs(start.x - end.x);
    const height = Math.abs(start.y - end.y);
    return width && height ? { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width, height } : null;
  };
  return (
    <>
      <div className={picker.cropWrap}>
        <div
          className={picker.cropImage}
          onPointerDown={(event) => {
            if (event.button !== 0 || drag.current || busy) return;
            drag.current = { id: event.pointerId, ...point(event), clientX: event.clientX, clientY: event.clientY, node: event.currentTarget };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => { if (drag.current?.id === event.pointerId) setPreview(selection(event)); }}
          onPointerCancel={event => { if (drag.current?.id === event.pointerId) finish(); }}
          onLostPointerCapture={event => { if (drag.current?.id === event.pointerId) finish(); }}
          onPointerUp={(event) => {
            if (drag.current?.id !== event.pointerId) return;
            const next = selection(event);
            if (next && !busy) onChange(next);
            finish();
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={image} alt="框选单品来源图片" draggable={false} />
          <span
            aria-hidden="true"
            style={{
              left: displayed.x * 100 + "%",
              top: displayed.y * 100 + "%",
              width: displayed.width * 100 + "%",
              height: displayed.height * 100 + "%",
            }}
          />
        </div>
      </div>
      <div className={picker.cropFields}>
        {(
          [
            ["x", "左侧 %"],
            ["y", "顶部 %"],
            ["width", "宽度 %"],
            ["height", "高度 %"],
          ] as const
        ).map(([key, label]) => (
          <Field key={key} label={label}>
            <Input
              type="number"
              min={0}
              max={100}
              aria-invalid={(key === "width" || key === "height") && displayed[key] <= 0 || undefined}
              disabled={busy}
              value={Math.round(displayed[key] * 100)}
              onChange={(event) => {
                const next = {
                  ...region,
                  [key]: Math.min(
                    1,
                    Math.max(0, Number(event.target.value) / 100),
                  ),
                };
                next.width = Math.min(next.width, 1 - next.x);
                next.height = Math.min(next.height, 1 - next.y);
                onChange(next);
              }}
            />
          </Field>
        ))}
      </div>
    </>
  );
}
