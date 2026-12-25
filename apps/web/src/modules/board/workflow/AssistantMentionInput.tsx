"use client";

import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { createPortal } from "react-dom";
import { AssistantComposer } from "../../../components/AssistantComposer";
import {
  afterSurfaceMotion,
  placeFloatingPanel,
} from "../../../components/interactions/floating-position";
import { findDraftMention, insertDraftMention } from "./discussion-references";
import {
  AssistantReferencePreview,
  referenceLabel,
} from "./AssistantReferencePreview";
import type { WorkflowNode } from "./workflow-api";
import styles from "./assistant-mention-input.module.css";

type ReferenceChoice = {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly type?: WorkflowNode["type"];
  readonly payload?: WorkflowNode["payload"];
  readonly createdAt?: string;
  readonly status?: string;
};
type Props = Omit<
  ComponentProps<typeof AssistantComposer>,
  "value" | "onChange"
> & {
  value: string;
  contextKey: string;
  nodes: readonly ReferenceChoice[];
  referencedIds: readonly string[];
  onValueChange: (value: string) => void;
  onAddReference: (id: string) => boolean;
};

export function AssistantMentionInput({
  value,
  contextKey,
  nodes,
  referencedIds,
  onValueChange,
  onAddReference,
  ref,
  ...props
}: Props) {
  const input = useRef<HTMLTextAreaElement | null>(null);
  const popup = useRef<HTMLDivElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const pendingCaret = useRef<{ value: string; caret: number } | null>(null);
  const [container, setContainer] = useState<Element | null>(null);
  const [selection, setSelection] = useState({ value: "", start: 0, end: 0 });
  const [focused, setFocused] = useState(false);
  const [composing, setComposing] = useState(false);
  const [dismissed, setDismissed] = useState("");
  const [chosen, setChosen] = useState({ key: "", id: "" });
  const [lengthError, setLengthError] = useState<{ key: string; id: string } | null>(null);
  const selectionKey = (text: string, start: number, end = start) =>
    JSON.stringify([contextKey, text, start, end]);
  const key = selectionKey(value, selection.start, selection.end);
  const canSuggest =
    focused &&
    !composing &&
    !props.disabled &&
    selection.value === value &&
    dismissed !== key &&
    value.includes("@");
  const mention = useMemo(
    () => canSuggest ? findDraftMention(value, selection.start, selection.end, nodes) : null,
    [canSuggest, nodes, selection.end, selection.start, value],
  );
  const open = mention !== null;

  const materialChoices = useMemo(() => {
    if (!open) return [];
    const materials = nodes
      .filter(
        (node) =>
          node.kind === "asset" &&
          node.type !== "legacy" &&
          node.type !== "media" &&
          node.status !== "proposed" &&
          node.title.trim(),
      )
      .map((node) => ({
        ...node,
        kind: "asset" as const,
        type: node.type ?? ("reference_text" as const),
        payload: node.payload ?? {},
      }));
    return materials.map((node) => {
      const label = referenceLabel(node, materials);
      return { node, label, search: `${label} ${node.title}`.toLocaleLowerCase() };
    });
  }, [nodes, open]);
  const choices = useMemo(() => {
    if (!mention) return [];
    const query = mention.query.toLocaleLowerCase();
    const matches: typeof materialChoices = [];
    for (const item of materialChoices) {
      if (referencedIds.includes(item.node.id) || !item.search.includes(query)) continue;
      matches.push(item);
      if (matches.length === 6) break;
    }
    return matches;
  }, [materialChoices, mention, referencedIds]);
  const activeIndex =
    chosen.key === key
      ? Math.max(
          0,
          choices.findIndex(({ node }) => node.id === chosen.id),
        )
      : 0;
  const active = choices[activeIndex]?.node;
  const listId = `${props.id}-references`;
  const hintId = `${listId}-hint`;
  const optionId = (index: number) => `${listId}-${index}`;

  function rememberSelection(element: HTMLTextAreaElement) {
    setContainer(element.closest("dialog[open]") ?? document.body);
    const { value, selectionStart: start, selectionEnd: end } = element;
    setSelection((current) =>
      current.value === value && current.start === start && current.end === end
        ? current
        : { value, start, end },
    );
  }

  function choose(node: ReferenceChoice) {
    if (!mention) return;
    const next = insertDraftMention(value, mention, node.title);
    if (props.maxLength && next.value.length > props.maxLength) {
      const invalid = { key, id: node.id };
      setChosen(invalid);
      setLengthError(invalid);
      return;
    }
    if (!onAddReference(node.id)) return;
    pendingCaret.current = next;
    setDismissed(selectionKey(next.value, next.caret));
    onValueChange(next.value);
    input.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      const anchor = input.current;
      const panel = popup.current;
      if (!anchor || !panel) return;
      if (document.hidden || anchor.closest("[hidden],[inert]")) {
        setFocused(false);
        return;
      }
      const viewport = window.visualViewport;
      const edgeTop = (viewport?.offsetTop ?? 0) + 8;
      const edgeLeft = (viewport?.offsetLeft ?? 0) + 8;
      const width = (viewport?.width ?? innerWidth) - 16;
      const bottom = edgeTop + (viewport?.height ?? innerHeight) - 16;
      const bounds = anchor.getBoundingClientRect();
      const above = Math.max(0, bounds.top - edgeTop - 8);
      const below = Math.max(0, bottom - bounds.bottom - 8);
      const isAbove = above >= Math.min(200, below);
      panel.style.width = `${Math.max(0, Math.min(320, Math.max(220, bounds.width), width))}px`;
      panel.style.maxHeight = `${isAbove ? above : below}px`;
      const size = panel.getBoundingClientRect();
      placeFloatingPanel(
        panel,
        Math.max(
          edgeLeft,
          Math.min(bounds.left, edgeLeft + width - size.width),
        ),
        Math.max(
          edgeTop,
          isAbove ? bounds.top - size.height - 8 : bounds.bottom + 8,
        ),
      );
    };
    position();
    const stop = afterSurfaceMotion(popup.current, position);
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(position);
    if (input.current) observer?.observe(input.current);
    if (popup.current) observer?.observe(popup.current);
    const outside = (event: Event) => {
      if (
        !popup.current?.contains(event.target as Node) &&
        event.target !== input.current
      )
        setFocused(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("visibilitychange", position);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    return () => {
      stop();
      observer?.disconnect();
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("visibilitychange", position);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
    };
  }, [open, key]);

  useLayoutEffect(() => {
    const next = pendingCaret.current;
    if (!next || next.value !== value || !input.current) return;
    input.current.setSelectionRange(next.caret, next.caret);
    pendingCaret.current = null;
  }, [value, dismissed]);

  useLayoutEffect(() => {
    const menu = list.current;
    const option = menu?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!menu || !option) return;
    const bounds = menu.getBoundingClientRect();
    const target = option.getBoundingClientRect();
    if (target.top < bounds.top) menu.scrollTop += target.top - bounds.top;
    if (target.bottom > bounds.bottom)
      menu.scrollTop += target.bottom - bounds.bottom;
  }, [key, active?.id, open]);

  return (
    <div
      className={styles.root}
      data-assistant-mention-input
      onBlur={(event) => {
        if (
          !event.currentTarget.contains(event.relatedTarget) &&
          !popup.current?.contains(event.relatedTarget)
        )
          setFocused(false);
      }}
    >
      {mention && container
        ? createPortal(
            <div
              className={styles.popup}
              ref={popup}
              data-assistant-mention-popup
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                setDismissed(key);
                input.current?.focus({ preventScroll: true });
              }}
            >
              <p
                id={hintId}
                className={choices.length ? styles.keyboardHint : styles.hint}
              >
                {choices.length
                  ? "↑ ↓ 选择，Enter 或 Tab 引用，Esc 关闭"
                  : "没有匹配的未引用对象，换个名称或使用“添加引用”。"}
              </p>
              {lengthError?.key === key && lengthError.id === active?.id ? (
                <p role="alert" className={styles.error}>
                  这项引用会超出输入长度，请先缩短正文。
                </p>
              ) : null}
              <div
                ref={list}
                id={listId}
                role="listbox"
                aria-label="引用画布节点"
                className={`${styles.choices} ${styles.referenceChoices}`}
              >
                {choices.map(({ node, label }, index) => (
                  <button
                    id={optionId(index)}
                    key={node.id}
                    role="option"
                    aria-selected={index === activeIndex}
                    type="button"
                    tabIndex={-1}
                    onPointerDown={(event) => {
                      if (event.pointerType !== "touch") event.preventDefault();
                    }}
                    onPointerMove={(event) => {
                      if (event.pointerType === "mouse" && index !== activeIndex)
                        setChosen({ key, id: node.id });
                    }}
                    onClick={() => choose(node)}
                  >
                    <AssistantReferencePreview node={node} compact />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>,
            container,
          )
        : null}
      <AssistantComposer
        {...props}
        value={value}
        ref={(element) => {
          input.current = element;
          if (typeof ref === "function") ref(element);
          else if (ref) ref.current = element;
        }}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-controls={mention ? listId : undefined}
        aria-activedescendant={
          mention && active ? optionId(activeIndex) : undefined
        }
        aria-describedby={
          [props["aria-describedby"], mention ? hintId : null]
            .filter(Boolean)
            .join(" ") || undefined
        }
        onChange={(event) => {
          setLengthError(null);
          setDismissed("");
          rememberSelection(event.currentTarget);
          onValueChange(event.currentTarget.value);
        }}
        onSelect={(event) => {
          rememberSelection(event.currentTarget);
          props.onSelect?.(event);
        }}
        onFocus={(event) => {
          setFocused(true);
          rememberSelection(event.currentTarget);
          props.onFocus?.(event);
        }}
        onCompositionStart={(event) => {
          setComposing(true);
          props.onCompositionStart?.(event);
        }}
        onCompositionEnd={(event) => {
          setComposing(false);
          rememberSelection(event.currentTarget);
          props.onCompositionEnd?.(event);
        }}
        onKeyDown={(event) => {
          if (mention) {
            const modified = event.ctrlKey || event.metaKey || event.altKey;
            if (!modified && event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setDismissed(key);
              return;
            }
            if (
              !modified && !event.shiftKey &&
              (event.key === "ArrowDown" || event.key === "ArrowUp") &&
              choices.length
            ) {
              event.preventDefault();
              const index =
                (activeIndex +
                  (event.key === "ArrowDown" ? 1 : -1) +
                  choices.length) %
                choices.length;
              const choice = choices[index];
              if (choice) setChosen({ key, id: choice.node.id });
              return;
            }
            if (
              !event.shiftKey &&
              (event.key === "Enter" || (!modified && event.key === "Tab" && active))
            ) {
              event.preventDefault();
              if (!modified && active && !event.repeat) choose(active);
              return;
            }
          }
          props.onKeyDown?.(event);
        }}
      />
    </div>
  );
}
