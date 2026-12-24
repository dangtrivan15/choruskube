import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "group/badge inline-flex w-fit shrink-0 items-center justify-center overflow-hidden rounded-full border border-transparent py-0.5 font-medium whitespace-nowrap transition-colors has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive [&>svg]:pointer-events-none",
  {
    variants: {
      variant: {
        default:
          "bg-tint-primary text-foreground [a]:hover:bg-tint-strong-primary",
        secondary:
          "bg-wash text-foreground [a]:hover:bg-wash-strong",
        destructive:
          "bg-tint-destructive text-foreground [a]:hover:bg-tint-strong-destructive",
        outline:
          "bg-wash text-foreground [a]:hover:bg-wash-strong",
        ghost:
          "hover:bg-wash",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-5 gap-1 px-2 text-xs [&>svg]:size-3!",
        compact: "h-4 gap-0.5 px-1.5 text-[11px] [&>svg]:size-2.5!",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  size = "default",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ variant, size }), className),
      },
      props
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  })
}

export { Badge, badgeVariants }
