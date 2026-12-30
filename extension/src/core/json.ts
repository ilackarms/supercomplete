/** Small helpers for data from outside: files, the command and the agent. */

export type Raw = Record<string, unknown>;

export function asObject(raw: unknown): Raw | undefined {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Raw) : undefined;
}

export function asText(raw: unknown): string {
  return typeof raw === "string" ? raw : "";
}

export function asList(raw: unknown): unknown[] {
  return Array.isArray(raw) ? raw : [];
}

/** One line without extra spaces. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function parseObject(text: string): Raw | undefined {
  try {
    return asObject(JSON.parse(text));
  } catch {
    return undefined;
  }
}
