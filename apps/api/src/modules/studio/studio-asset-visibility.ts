import { Prisma } from "@fashion/db";

export const internalCopyTool = "project-copy-internal";
export const internalStudioTools = [
  "wardrobe-material-mask", "wardrobe-material-detail", "wardrobe-correction-guide", internalCopyTool,
];

/** For relations already scoped by their parent project. */
export const studioAssetVisibility: Prisma.DesignAssetWhereInput = {
  AND: [
    { OR: [{ designStep: { is: null } }, { designStep: { is: { tool: { notIn: internalStudioTools } } } }] },
    { OR: [
      { generationTask: { is: null } },
      { generationTask: { is: { compiledPrompt: { equals: Prisma.AnyNull } } } },
      { generationTask: { is: { compiledPrompt: { path: ["notes"], equals: Prisma.AnyNull } } } },
      { generationTask: { is: { NOT: { compiledPrompt: { path: ["notes"], array_contains: ["wardrobe-material-alpha-probe:v1"] } } } } },
    ] },
  ],
};

/** Diagnostic masks and provider probes are not ordinary creative outputs. */
export function visibleStudioAssets(projectId: string): Prisma.DesignAssetWhereInput {
  return { projectId, ...studioAssetVisibility };
}
