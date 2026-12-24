import { ApiError } from "@/lib/api";

/**
 * A fresh key naming one reviewer click on a gate decision. Make it when the click happens and
 * send it with every retry of that click: on a gate decided by Workflow Update the server answers
 * a repeated key with the first click's outcome instead of deciding twice.
 */
export function newClickKey(): string {
  // getRandomValues, unlike crypto.randomUUID, also exists on a plain-HTTP origin.
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Retries, once, a decision whose reply was lost on the way: the request never got an answer
 * (fetch rejects with a TypeError) or a proxy answered in the server's place. The retry carries
 * the same click key, so it cannot decide a gate twice; a reply from the server is never retried.
 */
export function retryLostDecision(failureCount: number, error: Error): boolean {
  if (failureCount >= 1) return false;
  if (error instanceof ApiError) return LOST_REPLY_STATUSES.has(error.status);
  return error instanceof TypeError;
}

const LOST_REPLY_STATUSES = new Set([502, 504]);
