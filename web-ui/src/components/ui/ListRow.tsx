import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "@/lib/utils";

export type ListRowProps = useRender.ComponentProps<"div">;

// The wash is pointer-only and never pairs with pressable or hover-lift: a row has no resting tone.
export function ListRow({ className, render, ...props }: ListRowProps) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      { className: cn("flex items-center justify-between gap-4 rounded-lg p-3 transition-colors hover:bg-wash", className) },
      props,
    ),
    render,
    state: { slot: "list-row" },
  });
}
