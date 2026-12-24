import type { ReactNode } from "react";
import { SectionHeading } from "@/components/ui/SectionHeading";

interface IntegrationSectionProps {
  title: string;
  description: string;
  testId?: string;
  children: ReactNode;
}

export default function IntegrationSection({
  title,
  description,
  testId,
  children,
}: IntegrationSectionProps) {
  return (
    <div data-testid={testId} className="space-y-6">
      <div>
        <SectionHeading as="h3" variant="title">
          {title}
        </SectionHeading>
        <p className="text-muted-foreground text-sm">{description}</p>
      </div>
      {children}
    </div>
  );
}
