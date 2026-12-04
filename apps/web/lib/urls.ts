/** Returns the URL only if it uses http: or https:, blocking javascript: or malformed links. */
export function safeHttpUrl(input: string | null | undefined): string | null {
  if (!input) return null;
  try {
    const url = new URL(input);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function isHimalayasUrl(input: string | null | undefined): boolean {
  if (!input) return false;
  try {
    const host = new URL(input).hostname;
    return host === "himalayas.app" || host.endsWith(".himalayas.app");
  } catch {
    return false;
  }
}
