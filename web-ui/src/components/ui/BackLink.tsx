import * as React from "react";
import { ArrowLeft } from "lucide-react";
import { Link, type To } from "react-router";
import { cn } from "@/lib/utils";

export interface BackLinkProps {
  to: To;
  children: React.ReactNode;
  className?: string;
}

export function BackLink({ to, children, className }: BackLinkProps) {
  return (
    <Link
      data-slot="back-link"
      to={to}
      className={cn("flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground", className)}
    >
      <ArrowLeft aria-hidden className="size-4" />
      {children}
    </Link>
  );
}
