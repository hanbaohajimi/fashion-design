import { BadRequestException } from "@nestjs/common";
import { z } from "zod";

const projectName = z
  .string()
  .trim()
  .min(3, "项目名称至少需要 3 个字")
  .max(80, "项目名称不能超过 80 个字");

export const createProjectSchema = z.object({
  name: projectName,
});

export const updateProjectSchema = z
  .object({
    archived: z.boolean().optional(),
    name: projectName.optional(),
  })
  .refine((value) => value.archived !== undefined || value.name !== undefined, {
    message: "请至少提供一个需要更新的字段",
  });

export const listProjectsSchema = z.object({
  archived: z.enum(["active", "archived", "all"]).default("active"),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(50),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  search: z.string().trim().max(80).default(""),
});

export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type ListProjectsInput = z.infer<typeof listProjectsSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

const projectCursorSchema = z.strictObject({
  scope: z.string(),
  page: z.int().min(2),
  lastEditedAt: z.iso.datetime(),
  id: z.string().min(1).max(128),
});

function projectCursorScope(userId: string, input: ListProjectsInput): string {
  return JSON.stringify([userId, input.archived, input.search, input.limit]);
}

export function projectPageCursor(userId: string, input: ListProjectsInput, nextPage: number, last: { id: string; lastEditedAt: Date }): string {
  return Buffer.from(JSON.stringify({
    scope: projectCursorScope(userId, input), page: nextPage,
    lastEditedAt: last.lastEditedAt.toISOString(), id: last.id,
  })).toString("base64url");
}

export function readProjectPageCursor(userId: string, input: ListProjectsInput) {
  if (input.cursor === undefined) return null;
  try {
    if (input.cursor.length > 2000 || !/^[\w-]+$/u.test(input.cursor)) throw new Error();
    const cursor = projectCursorSchema.parse(JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8")));
    if (cursor.scope !== projectCursorScope(userId, input)) throw new Error();
    return { id: cursor.id, lastEditedAt: new Date(cursor.lastEditedAt), page: cursor.page };
  } catch {
    throw new BadRequestException({ code: "INVALID_PROJECT_CURSOR", message: "项目分页信息已失效，请重新加载列表" });
  }
}
