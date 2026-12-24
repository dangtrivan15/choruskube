import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"

import { cn } from "@/lib/utils"

// A Card inside a Card takes `in-data-[slot=card]:bg-card`, which beats a tint class passed through
// `className`: twMerge keeps both and the variant is emitted later. A tinted nested Card must not
// rely on `className` for its fill.
function Card({
  className,
  interactive = false,
  render,
  ...props
}: useRender.ComponentProps<"div"> & { interactive?: boolean }) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn(
          "rounded-lg bg-well text-card-foreground in-data-[slot=card]:bg-card",
          interactive && "hover-lift",
          className
        ),
      },
      props
    ),
    render,
    state: { slot: "card" },
  })
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn("flex flex-col gap-1.5 p-4", className)}
      {...props}
    />
  )
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div data-slot="card-content" className={cn("p-4 pt-0", className)} {...props} />
  )
}

export { Card, CardHeader, CardContent }
