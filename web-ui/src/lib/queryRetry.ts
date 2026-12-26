import { ApiError } from "@/lib/api";

// A 4xx answers the same on every try, so only other failures get the one retry.
export function retryServerErrorOnce(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 1;
}
