"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CompositionEvent } from "react";

/** 等输入法提交后再搜索，避免把拼音中的每一次变化当作查询。 */
export function useSearchQuery(value: string) {
  const [query, setQuery] = useState(value.trim());
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    if (composing) return;
    const timer = setTimeout(() => setQuery(value.trim()), 300);
    return () => clearTimeout(timer);
  }, [value, composing]);
  const onCompositionStart = useCallback(() => setComposing(true), []);
  const onCompositionEnd = useCallback(() => setComposing(false), []);
  return { query, pending: composing || query !== value.trim(), onCompositionStart, onCompositionEnd };
}

/** Keep typing synchronous while Next publishes location changes in a transition. */
export function useLibrarySearchInput(param: string, urlValue: string, maxLength: number) {
  const [value, setDraft] = useState(urlValue);
  const lastUrlValue = useRef(urlValue);
  const draft = useRef(urlValue);
  const composing = useRef(false);
  const search = useSearchQuery(value);
  const endComposition = search.onCompositionEnd;
  const writeLocation = useCallback((next: string) => {
    const url = new URL(window.location.href);
    lastUrlValue.current = next;
    if ((url.searchParams.get(param) ?? "") === next) return;
    if (next) url.searchParams.set(param, next);
    else url.searchParams.delete(param);
    window.history.replaceState(null, "", url);
  }, [param]);
  const setValue = useCallback((next: string) => {
    draft.current = next.slice(0, maxLength);
    setDraft(draft.current);
    if (!composing.current) writeLocation(draft.current);
  }, [maxLength, writeLocation]);

  useLayoutEffect(() => {
    const readLocation = () => (new URL(window.location.href).searchParams.get(param) ?? "").slice(0, maxLength);
    const restore = () => {
      lastUrlValue.current = readLocation();
      draft.current = lastUrlValue.current;
      composing.current = false;
      endComposition();
      setDraft(lastUrlValue.current);
    };
    if (readLocation() !== lastUrlValue.current) restore();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [param, urlValue, maxLength, endComposition]);

  return {
    ...search, value, setValue,
    onCompositionStart() {
      composing.current = true;
      search.onCompositionStart();
    },
    onCompositionEnd(event?: CompositionEvent<HTMLInputElement>) {
      composing.current = false;
      setValue(event?.currentTarget.value ?? draft.current);
      endComposition();
    },
  };
}
