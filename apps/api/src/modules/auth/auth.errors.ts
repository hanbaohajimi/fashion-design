export type AuthErrorCode =
  | "ACCOUNT_DELETED"
  | "AUTH_CONFIGURATION_ERROR"
  | "AUTH_RATE_LIMITED"
  | "AUTH_UNAVAILABLE"
  | "EMAIL_SEND_FAILED"
  | "INVALID_CREDENTIALS"
  | "INVALID_ORIGIN"
  | "INVALID_TOKEN"
  | "PASSWORD_UPDATE_FAILED"
  | "TOKEN_EXPIRED";

export class AuthFlowError extends Error {
  constructor(
    public readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AuthFlowError";
  }
}
