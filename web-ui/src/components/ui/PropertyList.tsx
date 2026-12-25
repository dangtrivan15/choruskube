import { Label } from "@/components/ui/label";
import { sectionHeadingVariants } from "@/components/ui/SectionHeading";
import { cn } from "@/lib/utils";

/** A borderless list of an item's fields: labels in one column, values in the other. */
export function PropertyList({
  children,
  className,
  style,
  "data-testid": testId,
}: {
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  "data-testid"?: string;
}) {
  return (
    <dl
      data-slot="property-list"
      data-testid={testId}
      className={cn("grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-6 gap-y-2", className)}
      style={style}
    >
      {children}
    </dl>
  );
}

export function Property({
  label,
  htmlFor,
  children,
  "data-testid": testId,
}: {
  label: string;
  htmlFor?: string;
  children: React.ReactNode;
  "data-testid"?: string;
}) {
  return (
    <>
      {/* A field's label names its control, so an operator's value is the control itself and a
          viewer's is the same value as text. */}
      <dt data-slot="property-label">
        {htmlFor ? (
          <Label variant="eyebrow" htmlFor={htmlFor}>
            {label}
          </Label>
        ) : (
          <span className={sectionHeadingVariants()}>{label}</span>
        )}
      </dt>
      <dd data-slot="property-value" data-testid={testId} className="min-w-0 text-sm">
        {children}
      </dd>
    </>
  );
}
