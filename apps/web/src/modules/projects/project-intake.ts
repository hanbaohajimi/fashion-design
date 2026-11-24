export interface ProjectIntakeStorage {
  getItem(key: string): string | null;
  removeItem(key: string): void;
  setItem(key: string, value: string): void;
}

const keyFor = (projectId: string): string =>
  `fashion:project-intake:${projectId}`;

export function writeProjectIntake(
  storage: ProjectIntakeStorage,
  projectId: string,
  prompt: string,
): void {
  if (!prompt.trim()) return;
  storage.setItem(keyFor(projectId), JSON.stringify({ prompt, version: 1 }));
}

export function peekProjectIntake(
  storage: ProjectIntakeStorage,
  projectId: string,
): string | null {
  const raw = storage.getItem(keyFor(projectId));
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const entry = parsed as { prompt?: unknown; brief?: unknown };
  const prompt = entry.prompt ?? entry.brief;
  return typeof prompt === "string" && prompt.trim() ? prompt : null;
}

export function clearProjectIntake(
  storage: ProjectIntakeStorage,
  projectId: string,
): void {
  storage.removeItem(keyFor(projectId));
}

