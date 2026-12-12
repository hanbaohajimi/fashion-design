import type { AuthRequest } from "@fashion/shared";

export interface AuthUser {
  readonly authId: string | null;
  readonly avatar: string | null;
  readonly createdAt: string;
  readonly deletedAt: string | null;
  readonly email: string;
  readonly id: string;
  readonly name: string | null;
}

export interface MeResponse {
  readonly user: AuthUser;
}

export interface SignInResponse {
  readonly ok: true;
  readonly projectId?: string;
  readonly user?: AuthUser;
  readonly showFeatureGuide?: true;
}

interface ErrorResponse {
  readonly message?: string;
}

export const AUTH_EXPIRED_EVENT = "fashion:auth-expired";

export async function readErrorMessage(
  response: Response,
  fallback: string,
): Promise<string> {
  if (response.status === 401 && typeof window !== "undefined") {
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
  }
  try {
    const body = (await response.json()) as ErrorResponse;
    return body.message ?? fallback;
  } catch {
    return fallback;
  }
}

export async function fetchMe(): Promise<Response> {
  return fetch("/api/me", {
    cache: "no-store",
    credentials: "include",
  });
}

export function submitAuth(input: AuthRequest): Promise<Response> {
  return fetch("/api/auth/login", {
    method: "POST",
    body: JSON.stringify(input),
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
  });
}

export function refreshSession(): Promise<Response> {
  return submitAuth({ action: "refresh" });
}

export async function logoutSession(): Promise<Response> {
  return fetch("/api/auth/logout", {
    method: "POST",
    cache: "no-store",
    credentials: "include",
  });
}
