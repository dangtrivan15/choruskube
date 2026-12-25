import type { TemplateAnalytics } from "@/lib/types";
import EmptyState from "@/components/ui/EmptyState";
import StatusDot from "@/components/ui/StatusDot";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import TruncatedText from "@/components/ui/TruncatedText";

interface TemplateTableProps {
  templates: TemplateAnalytics[];
}

export default function TemplateTable({ templates }: TemplateTableProps) {
  if (templates.length === 0) {
    return (
      <EmptyState
        variant="inline"
        title="No template data for this period"
        className="flex h-32 items-center justify-center"
      />
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Template</TableHead>
          <TableHead className="text-right">Runs</TableHead>
          <TableHead className="text-right">
            <span className="inline-flex items-center gap-1">
              <StatusDot tone="success" />
              Completed
            </span>
          </TableHead>
          <TableHead className="text-right">
            <span className="inline-flex items-center gap-1">
              <StatusDot tone="error" />
              Failed
            </span>
          </TableHead>
          <TableHead className="text-right">Success Rate</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {templates.map((r) => (
          <TableRow key={r.templateName}>
            <TableCell className="max-w-xs font-medium">
              <TruncatedText>{r.templateName}</TruncatedText>
            </TableCell>
            <TableCell className="text-right tabular-nums">{r.runCount}</TableCell>
            <TableCell className="text-right tabular-nums">{r.completedCount}</TableCell>
            <TableCell className="text-right tabular-nums">{r.failedCount}</TableCell>
            <TableCell className="text-right tabular-nums">{r.successRate.toFixed(1)}%</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
