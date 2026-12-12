const key = "fashion:pending-login-guide";
let pendingAccount: string | null = null;

export function rememberLoginGuide(accountId: string): void {
  pendingAccount = accountId;
  try { sessionStorage.setItem(key, accountId); } catch { /* The in-memory request survives client navigation. */ }
}

export function hasLoginGuide(accountId: string): boolean {
  if (pendingAccount === accountId) return true;
  try { return sessionStorage.getItem(key) === accountId; } catch { return false; }
}

export function clearLoginGuide(): void {
  pendingAccount = null;
  try { sessionStorage.removeItem(key); } catch { /* Storage may be unavailable. */ }
}
