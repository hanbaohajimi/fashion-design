"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button, Dialog } from "../../../components/ui";
import type { StudioAsset } from "../../studio/studio-ui";
import type { CollectionDetail } from "../generation/collection-types";
import { CreateCollectionForm } from "./CreateCollectionForm";
import { CollectionDirectory } from "./CollectionDirectory";
import { clearSeriesIntent } from "../../studio/collection-view-preference";
import { CanvasPanelHeader } from "./CanvasPanelHeader";
import panelStyles from "./canvas-panel.module.css";
import styles from "./workflow-project-panels.module.css";

export function WorkflowProjectPanels({ projectId, accountId, onCollection, assets, initialHeroAssetId,
  startCreating = false, text, onSearch, canEdit = true, active = true, embedded = false, collectionsOpen,
  onCollectionsOpenChange, hideTrigger = false,
}: {
  projectId: string; accountId: string | undefined; onCollection: (id: string, admission?: CollectionDetail) => void; assets: readonly StudioAsset[];
  initialHeroAssetId?: string | undefined; startCreating?: boolean; text: string; onSearch: (text: string) => void;
  canEdit?: boolean; active?: boolean; embedded?: boolean; collectionsOpen?: boolean; onCollectionsOpenChange?: (open: boolean) => void; hideTrigger?: boolean;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const [creating, setCreating] = useState(startCreating || Boolean(initialHeroAssetId));
  const open = collectionsOpen ?? localOpen;
  const showForm = creating && canEdit;
  const frame = useRef<HTMLDivElement>(null);
  const wasForm = useRef(showForm);
  useLayoutEffect(() => {
    if (wasForm.current === showForm) return;
    wasForm.current = showForm;
    if (active && open) frame.current?.querySelector<HTMLElement>(showForm ? "[data-series-create-heading]" : "[data-series-create],input[type=search]")?.focus({ preventScroll: true });
  }, [showForm, active, open]);
  function toggle(next: boolean) { setLocalOpen(next); onCollectionsOpenChange?.(next); }
  function select(id: string, admission?: CollectionDetail) { onCollection(id, admission); if (!embedded) toggle(false); }
  return <>
    {!hideTrigger && <Button onClick={() => toggle(true)}>系列</Button>}
    {open && <CollectionPanelSurface embedded={embedded} label={embedded ? "选择系列" : "系列工作台"}
      returnFocusSelector={hideTrigger ? '[data-guide="workspace-functions"]' : undefined} onClose={() => toggle(false)}>
      <div ref={frame} className={styles.picker}>
        <section hidden={showForm}>
          <div className={styles.catalog}>
            <header className={styles.heading}><h2>选择系列</h2>
              {canEdit && <Button data-series-create onClick={() => setCreating(true)}>新建系列</Button>}
            </header>
            <CollectionDirectory projectId={projectId} accountId={accountId} text={text} onSearch={onSearch} active={active && !showForm}
              onSelect={(id, hero) => { clearSeriesIntent(accountId, projectId, hero); select(id); }} />
          </div>
        </section>
        {showForm && <CreateCollectionForm projectId={projectId} accountId={accountId} assets={assets}
          active={active} initialHero={initialHeroAssetId} onOpen={select} onBack={() => setCreating(false)} />}
      </div>
    </CollectionPanelSurface>}
  </>;
}

function CollectionPanelSurface({
  embedded,
  children,
  label,
  onClose,
  returnFocusSelector,
}: {
  embedded: boolean;
  children: ReactNode;
  label: string;
  onClose: () => void;
  returnFocusSelector?: string | undefined;
}) {
  return embedded ? (
    <section aria-label={label}>{children}</section>
  ) : (
    <Dialog
      className={panelStyles.picker}
      label={label}
      onClose={onClose}
      returnFocusSelector={returnFocusSelector}
    >
      <div className={panelStyles.frame}>
        <CanvasPanelHeader
          title={label}
          onClose={onClose}
          closeLabel="关闭系列选择"
        />
        <div className={panelStyles.body}>{children}</div>
      </div>
    </Dialog>
  );
}
