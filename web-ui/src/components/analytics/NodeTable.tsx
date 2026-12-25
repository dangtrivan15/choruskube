import type { NodeAnalytics } from "@/lib/types";
import { formatNodeLabel } from "@/lib/nodeLabel";
import EmptyState from "@/components/ui/EmptyState";
import StatusDot from "@/components/ui/StatusDot";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import TruncatedText from "@/components/ui/TruncatedText";

interface NodeTableProps {
  nodes: NodeAnalytics[];
}

export default function NodeTable({ nodes }: NodeTableProps) {
  if (nodes.length === 0) {
    return (
      <EmptyState
        variant="inline"
        title="No node execution data for this period"
        className="flex h-32 items-center justify-center"
      />
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Node</TableHead>
          <TableHead className="text-right">Executions</TableHead>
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
        {nodes.map((r) => (
          <TableRow key={r.label}>
            <TableCell className="max-w-xs font-medium">
              <TruncatedText>{formatNodeLabel(r.label)}</TruncatedText>
            </TableCell>
            <TableCell className="text-right tabular-nums">{r.executionCount}</TableCell>
            <TableCell className="text-right tabular-nums">{r.completedCount}</TableCell>
            <TableCell className="text-right tabular-nums">{r.failedCount}</TableCell>
            <TableCell className="text-right tabular-nums">{r.successRate.toFixed(1)}%</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
