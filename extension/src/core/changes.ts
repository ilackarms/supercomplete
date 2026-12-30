/** Puts the changes of several files in one text with a size limit. */

export const MAX_CHANGES = 24_000;
export const MAX_ONE_FILE = 12_000;

export interface ChangedFile {
  path: string;
  text: string;
}

/** Files that often hold secrets. The agent gets the name without the content. */
export function looksSecret(path: string): boolean {
  const name = path.split("/").pop()!.toLowerCase();
  return /^\.env(\.|$)(?!example$|sample$)/.test(name) || /\.(pem|key|p12|pfx|jks|keystore)$/.test(name) || /^(id_(rsa|dsa|ecdsa|ed25519)|\.npmrc|\.netrc|credentials(\.json)?)$/.test(name);
}

/** The file `first` comes first, so the limit removes other files before it. */
export function formatChanges(files: readonly ChangedFile[], first: string): string {
  if (files.length === 0) return "There are no changes.";
  const sorted = [...files].sort((a, b) => Number(b.path === first) - Number(a.path === first));
  const parts: string[] = [];
  const left: string[] = [];
  let used = 0;
  for (const file of sorted) {
    if (looksSecret(file.path)) {
      parts.push(`${file.path}: changed. The content is not here, because this file can hold secrets.`);
      continue;
    }
    const limit = Math.min(MAX_ONE_FILE, MAX_CHANGES - used);
    if (limit < 500) {
      left.push(file.path);
      continue;
    }
    const text = file.text.length > limit ? `${file.text.slice(0, limit)}\n[cut: ${file.text.length - limit} more characters]` : file.text;
    used += Math.min(file.text.length, limit);
    parts.push(text);
  }
  if (left.length > 0) {
    const names = left.slice(0, 50).join(", ");
    parts.push(`[cut: ${left.length} more changed files: ${names}${left.length > 50 ? ", and others" : ""}]`);
  }
  return parts.join("\n\n");
}
