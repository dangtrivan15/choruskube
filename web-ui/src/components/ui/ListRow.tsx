import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "@/lib/utils";

export type ListRowProps = useRender.ComponentProps<"div">;

// A scroll under a resting pointer moves rows under it, and a keyboard action never animates, so
// the wash switches instantly.
export function ListRow({ className, render, ...props }: ListRowProps) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      { className: cn("flex items-center justify-between gap-4 rounded-lg p-3 hover:bg-wash", className) },
      props,
    ),
    render,
    state: { slot: "list-row" },
  });
}
