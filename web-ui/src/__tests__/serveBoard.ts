import type { PageResponse, SortParam } from "@/lib/types";

type GetPage = {
  mockImplementation(fn: (path: string, pagination?: { page?: number; size?: number; sort?: SortParam | SortParam[] | null }) => Promise<unknown>): unknown;
};

type BoardItem = { id: string; updatedAt?: string; stage?: string; status?: string; progress?: { totalTasks: number; doneTasks: number } };

/** The lane the server puts an Epic or Story in: Done when every Task is done and it is not rolled out. */
export function laneOf(item: BoardItem): string {
  const done = !!item.progress && item.progress.totalTasks > 0 && item.progress.doneTasks === item.progress.totalTasks;
  return done && item.stage !== "rolled_out" ? "done" : (item.stage ?? "");
}

/**
 * Serves `api.getPage` the way the server does for a board column: `lane` (Epics, Stories) or
 * `status` (Tasks) picks the column, `readiness=READY` keeps what `isReady` accepts, and
 * `updatedAt` sorting orders it, and `page`/`size` slice it with `totalElements` counting the whole column.
 */
export function serveBoard<T extends BoardItem>(
  getPage: GetPage,
  initial: T[],
  options: { isReady?: (item: T) => boolean } = {},
) {
  let items = initial;
  getPage.mockImplementation((path, pagination) => {
    const params = new URL(path, "http://x").searchParams;
    const lane = params.get("lane");
    const status = params.get("status");
    const ready = params.get("readiness") === "READY";
    const inColumn = items
      .filter((item) => (lane ? laneOf(item) === lane : status ? item.status === status : true))
      .filter((item) => !ready || !options.isReady || options.isReady(item));
    // Newest change first, as the server orders a column the board asks to sort by updatedAt.
    if ([pagination?.sort ?? []].flat()[0]?.field === "updatedAt") {
      inColumn.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    }
    const size = pagination?.size ?? 20;
    const number = pagination?.page ?? 0;
    const content = inColumn.slice(number * size, (number + 1) * size);
    const totalPages = Math.max(1, Math.ceil(inColumn.length / size));
    const page: PageResponse<T> = {
      content,
      totalElements: inColumn.length,
      totalPages,
      size,
      number,
      first: number === 0,
      last: number >= totalPages - 1,
      empty: content.length === 0,
    };
    return Promise.resolve(page);
  });
  return {
    /** What the server holds from the next request on. */
    set(next: T[]) {
      items = next;
    },
  };
}
