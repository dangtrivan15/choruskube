import { useMemo } from "react";
import {
  useInfiniteQuery,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { ListStatus } from "@/components/ui/ListState";
import type { PageResponse } from "@/lib/types";

export const BOARD_COLUMN_PAGE_SIZE = 50;

/** The list an item belongs to; also the first segment of every column's key. */
export type BoardKind = "epics" | "stories" | "tasks";

type Filters = Record<string, string>;
type ColumnCache<T> = InfiniteData<PageResponse<T>, number>;

// Epics and Stories are served by lane, Tasks by their stored status.
const COLUMN_PARAM: Record<BoardKind, string> = { epics: "lane", stories: "lane", tasks: "status" };

// The kind comes first so the roadmap subscription's prefix invalidation refreshes every column.
function columnKey(kind: BoardKind, column: string, filters: Filters) {
  return [kind, "board", column, filters] as const;
}

function columnPath(kind: BoardKind, column: string, filters: Filters) {
  const params = new URLSearchParams({ [COLUMN_PARAM[kind]]: column, ...filters });
  return `/${kind}?${params.toString()}`;
}

/**
 * One board column's items, loaded a page at a time. `total` is the server's count for the column
 * alone, so it stays right while only some of the column is loaded.
 */
export function useBoardColumn<T extends { id: string }>(
  kind: BoardKind,
  column: string,
  filters: Filters = {},
) {
  const query = useInfiniteQuery({
    queryKey: columnKey(kind, column, filters),
    queryFn: ({ pageParam }) =>
      api.getPage<PageResponse<T>>(columnPath(kind, column, filters), {
        page: pageParam,
        size: BOARD_COLUMN_PAGE_SIZE,
      }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, page) => n + page.content.length, 0);
      return loaded < last.totalElements ? pages.length : undefined;
    },
    refetchInterval: 15_000,
    placeholderData: (prev) => prev,
  });

  const items = useMemo(() => {
    // A card that moves while pages load can sit on two of them for a moment.
    const seen = new Set<string>();
    return (query.data?.pages ?? [])
      .flatMap((page) => page.content)
      .filter((item) => !seen.has(item.id) && seen.add(item.id));
  }, [query.data]);

  const total = query.data?.pages[0]?.totalElements ?? 0;
  const remaining = Math.max(0, total - items.length);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;

  const showMore = () => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  };

  return {
    query,
    items,
    total,
    hasMore: hasNextPage,
    remaining,
    showMore,
    /** What a `BoardColumn` takes as `more`: absent once everything is loaded. */
    more: hasNextPage
      ? { count: Math.min(remaining, BOARD_COLUMN_PAGE_SIZE), loading: isFetchingNextPage, onShow: showMore }
      : undefined,
  };
}

export type BoardColumnState<T extends { id: string }> = ReturnType<typeof useBoardColumn<T>>;

type BoardColumnQuery = { isLoading: boolean; isError: boolean; data: unknown };

/** A board is loading while any column is, and failed only when a column failed with nothing to show. */
export function boardStatus(columns: BoardColumnQuery[]): ListStatus {
  if (columns.some((c) => c.isLoading)) return "loading";
  if (columns.some((c) => c.isError && c.data === undefined)) return "error";
  return "ready";
}

interface Placement<T> {
  originKey: QueryKey;
  /** Absent when the target column was never loaded. */
  targetKey?: QueryKey;
  item: T;
  pageIndex: number;
  index: number;
}

export interface BoardMoveContext<T> {
  placements: Placement<T>[];
}

function withTotal<T>(data: ColumnCache<T>, delta: number): ColumnCache<T> {
  return {
    ...data,
    pages: data.pages.map((page) => ({ ...page, totalElements: Math.max(0, page.totalElements + delta) })),
  };
}

function removeItem<T extends { id: string }>(data: ColumnCache<T>, id: string) {
  const pageIndex = data.pages.findIndex((page) => page.content.some((item) => item.id === id));
  if (pageIndex < 0) return undefined;
  const index = data.pages[pageIndex].content.findIndex((item) => item.id === id);
  const item = data.pages[pageIndex].content[index];
  const pages = data.pages.map((page, i) =>
    i === pageIndex ? { ...page, content: page.content.filter((c) => c.id !== id) } : page,
  );
  return { data: withTotal({ ...data, pages }, -1), item, pageIndex, index };
}

function insertItem<T>(data: ColumnCache<T>, item: T, pageIndex: number, index: number): ColumnCache<T> {
  const at = Math.min(pageIndex, data.pages.length - 1);
  if (at < 0) return data;
  const pages = data.pages.map((page, i) =>
    i === at ? { ...page, content: [...page.content.slice(0, index), item, ...page.content.slice(index)] } : page,
  );
  return withTotal({ ...data, pages }, 1);
}

// Two caches of one column differ only by filter, so the key's last segment pairs an origin with its target.
function sameFilters(a: QueryKey, b: QueryKey) {
  return JSON.stringify(a[3]) === JSON.stringify(b[3]);
}

/**
 * Moves a card to the top of `target`'s first page in every loaded copy of the board, and takes it
 * out of the column it came from, adjusting both totals. Each filtered copy moves on its own, so a
 * card never lands in a copy it was not in.
 */
export async function moveBoardItem<T extends { id: string }>(
  queryClient: QueryClient,
  kind: BoardKind,
  id: string,
  target: string,
  moved: (item: T) => T,
): Promise<BoardMoveContext<T>> {
  await queryClient.cancelQueries({ queryKey: [kind, "board"] });
  const caches = queryClient.getQueriesData<ColumnCache<T>>({ queryKey: [kind, "board"] });
  const placements: Placement<T>[] = [];

  for (const [originKey, data] of caches) {
    if (!data || originKey[2] === target) continue;
    const removal = removeItem(data, id);
    if (!removal) continue;
    queryClient.setQueryData<ColumnCache<T>>(originKey, removal.data);
    const targetKey = caches.map(([key]) => key).find((key) => key[2] === target && sameFilters(key, originKey));
    if (targetKey) {
      queryClient.setQueryData<ColumnCache<T> | undefined>(targetKey, (current) =>
        current ? insertItem(current, moved(removal.item), 0, 0) : current,
      );
    }
    placements.push({
      originKey,
      targetKey,
      item: removal.item,
      pageIndex: removal.pageIndex,
      index: removal.index,
    });
  }
  return { placements };
}

/**
 * Puts a failed move back. A copy is restored only if the card is still where this move put it: a
 * later drag of the same card has already moved it on, and restoring over that would undo it.
 */
export function undoBoardMove<T extends { id: string }>(
  queryClient: QueryClient,
  id: string,
  context: BoardMoveContext<T> | undefined,
) {
  for (const { originKey, targetKey, item, pageIndex, index } of context?.placements ?? []) {
    if (targetKey) {
      const target = queryClient.getQueryData<ColumnCache<T>>(targetKey);
      const removal = target && removeItem(target, id);
      if (!removal) continue;
      queryClient.setQueryData<ColumnCache<T>>(targetKey, removal.data);
    }
    queryClient.setQueryData<ColumnCache<T> | undefined>(originKey, (current) =>
      current ? insertItem(current, item, pageIndex, index) : current,
    );
  }
}
