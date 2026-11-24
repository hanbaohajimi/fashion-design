import { z } from "zod";

export const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 72;
export const MAX_SIGN_IN_PASSWORD_LENGTH = 1024;
const PASSWORD_LINK_PURPOSES = ["signup", "recovery"] as const;
export type PasswordLinkPurpose = (typeof PASSWORD_LINK_PURPOSES)[number];

export function newPasswordError(password: string): string | null {
  if (password.length > MAX_PASSWORD_BYTES || new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) {
    return "密码过长，请减少字符数。";
  }
  if ([...password].length < MIN_PASSWORD_LENGTH) {
    return `密码至少需要 ${MIN_PASSWORD_LENGTH} 个字符。`;
  }
  return null;
}

const email = z.string().trim().max(254).toLowerCase().pipe(z.email());
const newPassword = z.string().max(MAX_PASSWORD_BYTES).superRefine((value, context) => {
  const message = newPasswordError(value);
  if (message) context.addIssue({ code: "custom", message });
});

export const passwordLinkSchema = z.object({
  purpose: z.enum(PASSWORD_LINK_PURPOSES),
  tokenHash: z.string().regex(/^[0-9a-zA-Z_-]{32,256}$/u),
});

export const authRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("password"), email, password: z.string().min(1).max(MAX_SIGN_IN_PASSWORD_LENGTH) }),
  z.strictObject({ action: z.literal("register"), email }),
  z.strictObject({ action: z.literal("recover"), email }),
  z.strictObject({
    action: z.literal("set-password"),
    ...passwordLinkSchema.shape,
    password: newPassword,
  }),
  z.strictObject({ action: z.literal("refresh") }),
]);

export type AuthRequest = z.infer<typeof authRequestSchema>;
