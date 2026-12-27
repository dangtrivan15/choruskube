import { ApiError } from "@/lib/api";

function isFinalClientError(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

// A 4xx answers the same on every try, so only other failures get the one retry.
export function retryServerErrorOnce(failureCount: number, error: unknown): boolean {
  if (isFinalClientError(error)) return false;
  return failureCount < 1;
}

// 404 keeps its retries: a read can beat its write's commit. Any other 4xx answers the same on every try.
export function retryTransientFailures(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status === 404) return failureCount < 3;
  if (isFinalClientError(error)) return false;
  return failureCount < 3;
}
