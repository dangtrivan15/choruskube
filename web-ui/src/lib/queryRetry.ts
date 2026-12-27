import { ApiError, RefusedPathError } from "@/lib/api";

// One retry covers a read that beat its write's commit (404) and a passing server or network fault.
// Any other 4xx, and a path the client refused, answers the same on every try.
export function retryTransientFailures(failureCount: number, error: unknown): boolean {
  if (error instanceof RefusedPathError) return false;
  if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 404) {
    return false;
  }
  return failureCount < 1;
}
