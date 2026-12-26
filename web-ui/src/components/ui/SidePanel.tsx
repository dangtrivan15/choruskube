import { useCallback, useEffect, useRef } from "react";
import { PanelRightOpen, X } from "lucide-react";
import BottomSheet from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/button";
import ResizeHandle from "@/components/ui/ResizeHandle";

export interface SidePanelProps {
  /** true: floats over the content; false: the BottomSheet. */
  docked: boolean;
  open: boolean;
  /** Docked: the open/close is a keyboard action, so it does not slide. */
  instant?: boolean;
  /** The docked ✕, or the sheet's dismiss. */
  onClose: () => void;
  /** The aside's accessible name, or the sheet's title. */
  title: string;
  /** Sheet only. */
  hideTitle?: boolean;
  /** The docked ✕'s aria-label. */
  closeLabel?: string;
  closeTestId?: string;
  /** Docked width in px. */
  width?: number;
  resize?: { isDragging: boolean; onPointerDown: (e: React.PointerEvent) => void };
  closeRef?: React.Ref<HTMLButtonElement>;
  /** Docked: the pill takes the panel's place when it is hidden, so a hidden panel is one click from back. */
  reopen?: { label: string; "data-testid": string; onClick: () => void; ref?: React.Ref<HTMLButtonElement> };
  "data-testid"?: string;
  sheetTestId?: string;
  children: React.ReactNode;
}

/** A panel that floats over its content on wide screens and is the bottom sheet below. */
export function SidePanel({
  docked,
  open,
  instant,
  onClose,
  title,
  hideTitle,
  closeLabel = "Close",
  closeTestId,
  width = 330,
  resize,
  closeRef,
  reopen,
  "data-testid": dataTestId,
  sheetTestId,
  children,
}: SidePanelProps) {
  const ownCloseRef = useRef<HTMLButtonElement | null>(null);
  const setCloseRef = useCallback(
    (node: HTMLButtonElement | null) => {
      ownCloseRef.current = node;
      if (typeof closeRef === "function") closeRef(node);
      else if (closeRef) closeRef.current = node;
    },
    [closeRef],
  );

  // A keyboard user who just asked for the panel needs focus inside it.
  const instantRef = useRef(instant);
  instantRef.current = instant;
  useEffect(() => {
    if (docked && open && instantRef.current) ownCloseRef.current?.focus();
  }, [docked, open]);

  if (!docked) {
    return (
      <BottomSheet
        open={open}
        onOpenChange={(o) => {
          if (!o) onClose();
        }}
        title={title}
        hideTitle={hideTitle}
        data-testid={sheetTestId}
      >
        <div className="px-4 pb-4">{children}</div>
      </BottomSheet>
    );
  }

  const aside = (
    <aside
      aria-label={title}
      data-testid={dataTestId}
      data-open={open || undefined}
      data-instant={instant || undefined}
      inert={!open}
      style={{ width }}
      className="absolute bottom-3.5 right-3.5 top-0 z-10 flex flex-col rounded-xl bg-popover text-popover-foreground shadow-overlay motion-panel"
    >
      {resize && (
        <div className="absolute inset-y-3 -left-1 flex">
          <ResizeHandle side="left" isDragging={resize.isDragging} onPointerDown={resize.onPointerDown} />
        </div>
      )}
      <Button
        ref={setCloseRef}
        variant="ghost"
        size="icon-sm"
        data-testid={closeTestId}
        aria-label={closeLabel}
        onClick={onClose}
        className="absolute right-2.5 top-2.5 z-10 text-muted-foreground hover:text-foreground"
      >
        <X className="size-4" />
      </Button>
      <div className="@container min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-4 pt-3.5">{children}</div>
    </aside>
  );
  if (!reopen) return aside;
  return (
    <>
      {aside}
      {!open && (
        <Button
          variant="ghost"
          size="sm"
          ref={reopen.ref}
          data-testid={reopen["data-testid"]}
          onClick={reopen.onClick}
          className="absolute right-3.5 top-0 z-10 rounded-full bg-popover shadow-overlay hover:bg-[color-mix(in_srgb,var(--foreground)_7%,var(--popover))]"
        >
          <PanelRightOpen data-icon="inline-start" />
          {reopen.label}
        </Button>
      )}
    </>
  );
}
