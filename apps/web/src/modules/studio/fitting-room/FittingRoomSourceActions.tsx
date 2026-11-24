"use client";

import { Button } from "../../../components/ui";
import { useGuardedRouter } from "../../use-guarded-router";
import { fittingRoomHref, type FittingRoomSource } from "./fitting-room-state";
import styles from "./fitting-room.module.css";

export function FittingRoomSourceActions({
  projectId, source, canEdit, garment = true, model = true,
}: {
  projectId: string; source: FittingRoomSource; canEdit: boolean; garment?: boolean; model?: boolean;
}) {
  const router = useGuardedRouter();
  if (!canEdit) return null;
  const open = (usage: "garment" | "model") => {
    void router.push(fittingRoomHref(projectId, { source, usage, fromProjectId: projectId }));
  };
  return <div className={styles.secondaryActions}>
    {garment ? <Button onClick={() => open("garment")}>加入试衣间</Button> : null}
    {model ? <Button onClick={() => open("model")}>用于试衣模特</Button> : null}
  </div>;
}
