"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Dialog, DialogFooter, DialogHeading } from "../ui";
import styles from "../workspace-ui.module.css";

export function useDraftSwitchDialog() {
  const pending = useRef<((allowed: boolean) => void) | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(
    () => () => {
      pending.current?.(false);
      pending.current = null;
    },
    [],
  );

  const confirm = () => {
    if (pending.current) return Promise.resolve(false);
    setOpen(true);
    return new Promise<boolean>((resolve) => {
      pending.current = resolve;
    });
  };

  const close = (allowed: boolean) => {
    pending.current?.(allowed);
    pending.current = null;
    setOpen(false);
  };

  return {
    confirm,
    dialog: open ? (
      <Dialog label="切换资料" className={styles.draftConfirmation} onClose={() => close(false)}>
        <DialogHeading title="保留草稿并切换资料？" description="再次打开这份资料时，可以从本机草稿继续编辑。" onClose={() => close(false)} />
        <DialogFooter>
            <Button onClick={() => close(false)}>继续编辑</Button>
            <Button variant="primary" onClick={() => close(true)}>
              保留草稿并切换
            </Button>
        </DialogFooter>
      </Dialog>
    ) : null,
  };
}
