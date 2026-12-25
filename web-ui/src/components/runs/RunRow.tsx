import type { CSSProperties } from "react";
import { Link } from "react-router";
import { SoftwareProjectFact } from "@/components/software-projects/SoftwareProjectFact";
import { ListRow } from "@/components/ui/ListRow";
import { MetaLine } from "@/components/ui/MetaLine";
import { RelativeTime } from "@/components/ui/RelativeTime";
import TruncatedText from "@/components/ui/TruncatedText";
import { runTitle } from "@/lib/runTitle";
import type { RunSummary } from "@/lib/types";
import AutopilotRunBadge from "./AutopilotRunBadge";
import RunStatusBadge from "./RunStatusBadge";

interface RunRowProps {
  run: RunSummary;
  className?: string;
  style?: CSSProperties;
}

export default function RunRow({ run, className, style }: RunRowProps) {
  const title = runTitle(run);
  return (
    <ListRow data-testid="run-row" data-run-id={run.id} className={className} style={style}>
      <Link to={`/runs/${run.id}`} className="min-w-0 flex-1">
        <TruncatedText as="div" data-testid="run-row-title" className="text-sm font-medium">
          {title}
        </TruncatedText>
        <MetaLine className="mt-1" data-testid="run-row-meta">
          <RunStatusBadge status={run.status} />
          {run.autopilotId != null && <AutopilotRunBadge autopilotId={run.autopilotId} />}
          {title !== run.templateName && <span>{run.templateName}</span>}
          {run.softwareProject && <SoftwareProjectFact project={run.softwareProject} />}
          <RelativeTime date={run.startedAt ?? run.createdAt} prefix={run.startedAt ? "started" : "created"} />
        </MetaLine>
      </Link>
    </ListRow>
  );
}
