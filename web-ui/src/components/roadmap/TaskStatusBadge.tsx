import { Badge } from "@/components/ui/badge";
interface Props {
  status: string;
}

function statusBadge(status: string) {
  switch (status) {
    case "backlog":
      return <Badge variant="outline">backlog</Badge>;
    case "in_progress":
      return <Badge variant="secondary">in progress</Badge>;
    case "done":
      return <Badge variant="default">done</Badge>;
    default:
      return <Badge variant="outline">{status}</Badge>;
  }
}

/** Not StageBadge: a Task has no board stage, and its terminal state is "done", not "rolled out". */
export default function TaskStatusBadge({ status }: Props) {
  return statusBadge(status);
}
