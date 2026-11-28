import { useId, useLayoutEffect, useRef, type RefObject } from "react";
import { createImeGuard } from "../../../components/assistant-ime";
import { useArtworkRename, type ArtworkRenameOptions } from "./use-artwork-rename";
import styles from "./artwork-name-input.module.css";

export function ArtworkNameInput({ returnFocusRef, ...options }: ArtworkRenameOptions & {
  returnFocusRef: RefObject<HTMLButtonElement | null>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const ime = useRef(createImeGuard());
  const { name, error, saving, changeName, save, cancel } = useArtworkRename({
    ...options,
    onClose: () => {
      const field = input.current;
      if (!field) return;
      const document = field.ownerDocument;
      const returnFocus = document.activeElement === field;
      options.onClose();
      if (returnFocus) {
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) returnFocusRef.current?.focus({ preventScroll: true });
        });
      }
    },
  });
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);

  return (
    <span className={styles.field} data-artwork-name-editor>
      <input
        ref={input}
        aria-label="作品名"
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        aria-busy={saving}
        value={name}
        maxLength={200}
        autoComplete="off"
        spellCheck={false}
        readOnly={saving}
        onChange={event => changeName(event.currentTarget.value)}
        onCompositionStart={() => ime.current.start()}
        onCompositionEnd={() => ime.current.end()}
        onPointerDown={event => event.stopPropagation()}
        onPointerUp={event => event.stopPropagation()}
        onBlur={event => { if (event.currentTarget.ownerDocument.hasFocus()) cancel(); }}
        onKeyDownCapture={event => {
          // The canvas also listens for native keyboard events in the bubble phase.
          if (event.key === "Tab") return;
          event.stopPropagation();
          if (ime.current.blocks(event.nativeEvent)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            void save();
          } else if (event.key === "Escape") {
            event.preventDefault();
            cancel();
          }
        }}
      />
      {error ? <span id={errorId} className={styles.error} role="alert">{error}</span> : null}
    </span>
  );
}
