# Pages compose shared blocks for list states and dialogs

**Status:** current

## Context

Each page wrote its own loading, error and empty copy, and its own dialog body and footer error, so the
same state looked and behaved differently from page to page.

## Decision

**1. A page loads data and chooses the words; a block takes inputs and renders.** A block is added once a
second place needs it, not before.

**2. "Empty" means a load that succeeded and returned nothing.** A failed load shows the error with Retry,
never the empty copy. A failed background refetch that still has cached data keeps showing the data:
`listStatus` returns `error` only when `isError` is set and there is no data, and loading beats error beats
empty. That rule lives only in `listStatus` (`web-ui/src/components/ui/ListState.tsx`); a list, table or
panel that renders through `ListState` passes its query to it instead of re-deriving the order. Views that
do not render through `ListState`, today the single-doc page and the Story spec panel, still order their own.

**3. The blocks so far.**
- `ListState`, with `listStatus` and `InlineLoading`. Its `empty` prop is optional, for a list that shows
  nothing when empty.
- `EmptyState` in the variants `block`, `compact` and `inline`.
- `ConfirmDialog`. A caller resolves its error text with `apiErrorMessage` and a fallback.
- `DialogBody` and `DialogError`, in `ui/dialog.tsx`.
- `TableEmptyRow` in `ui/table.tsx`, and `TableErrorRow` in `ListState.tsx`.

**4. A scanner enforces it.** `web-ui/src/__tests__/block-hygiene.ts` flags any `className="…"` string or
`cn(…)` string argument whose class tokens contain a whole recipe: `empty-block`, `empty-dashed`,
`dialog-scroll-body` or `dialog-footer-error`. Its only exceptions are the `ui/` files that define the
recipes: `EmptyState.tsx`, `dialog.tsx` and `ListState.tsx`.

## Consequences

- A page that needs a state or dialog shape the blocks lack extends the block with an optional prop, so
  every existing caller keeps working.
- The scanner reads each string literal alone. A recipe split across several `cn` arguments, a template
  literal or a conditional expression is not seen, so review still has to catch those.
- A downstream build can call `findBlockCopies` and `scanBlockSource` to scan its own tree.
