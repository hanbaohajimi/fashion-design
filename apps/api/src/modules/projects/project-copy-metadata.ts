import type { Prisma } from "@fashion/db";
import { z } from "zod";
import {
  emptyProjectDesignContext,
  projectDesignContextStateSchema,
  type ProjectDesignContextState,
} from "../design-context/design-context.schemas";

const copySuffix = " 副本";
const context = projectDesignContextStateSchema.shape;
const copyObjectiveSchema = z.object({
  version: context.version.optional(),
  currentObjective: context.currentObjective,
  objectiveOrigin: context.objectiveOrigin.catch(null),
  objectiveSourceNodeIds: context.objectiveSourceNodeIds,
});

export function projectCopyName(name: string): string {
  const prefix = name.trim().slice(0, 80 - copySuffix.length).replace(/[\uD800-\uDBFF]$/u, "").trimEnd();
  return (prefix || "未命名项目") + copySuffix;
}

export function projectCopyContext(value: Prisma.JsonValue): ProjectDesignContextState {
  const copy = emptyProjectDesignContext();
  const parsed = copyObjectiveSchema.safeParse(value);
  // Older projects could promote a canvas text node to the project goal automatically.
  if (!parsed.success || parsed.data.objectiveSourceNodeIds.length) return copy;
  const objective = parsed.data.currentObjective?.trim();
  if (!objective) return copy;
  return {
    ...copy,
    initialObjective: objective,
    currentObjective: objective,
    objectiveOrigin: parsed.data.objectiveOrigin,
  };
}
