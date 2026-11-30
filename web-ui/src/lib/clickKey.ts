/**
 * A fresh key per decision click; the API derives the decision's id from it, so a resent request
 * returns the first answer. crypto.randomUUID exists only in a secure context, and without this
 * fallback a stack reached over plain HTTP by a LAN address would fail every decision.
 */
export function newClickKey(): string {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
