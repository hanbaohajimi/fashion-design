"use client";
import { Dialog } from "../../../components/ui";
import controls from "../../../components/ui.module.css";
import type { ComponentProps } from "react";

export function WorkflowDialog(props: ComponentProps<typeof Dialog>) {
  return <Dialog {...props} className={`${controls.controlSurface} ${props.className ?? ""}`} />;
}
