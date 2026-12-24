import { Checkbox } from "@/components/ui/checkbox";
import { Field, fieldHintId } from "@/components/ui/field";
import RepoDependencyGraph from "@/components/repo-groups/RepoDependencyGraph";
import type { RepoGroupMember, RepoGroupTestScopeRequest } from "@/lib/types";
import { SectionHeading } from "@/components/ui/SectionHeading";

interface Props {
  members: RepoGroupMember[];
  value: RepoGroupTestScopeRequest;
  onChange: (v: RepoGroupTestScopeRequest) => void;
  error?: string;
}

/**
 * Controlled "Testing" section of the repo-group dialog: the affected-only
 * switch plus the graph of which members depend on which. Turning the switch
 * off hides the graph but keeps the arrows, so toggling back loses nothing.
 */
export default function RepoGroupTestScopeSection({ members, value, onChange, error }: Props) {
  return (
    <section className="flex flex-col gap-2">
      <SectionHeading as="h3">Testing</SectionHeading>
      <Field
        label="Test only affected repos"
        htmlFor="repo-group-affected-only"
        orientation="horizontal"
        description="Runs a repo's tests only when the run changed it or a repo it depends on."
      >
        <Checkbox
          id="repo-group-affected-only"
          role="switch"
          aria-describedby={fieldHintId("repo-group-affected-only")}
          checked={value.affectedOnly}
          onChange={(e) => onChange({ ...value, affectedOnly: e.target.checked })}
        />
      </Field>

      {value.affectedOnly &&
        (members.length < 2 ? (
          <p className="text-xs text-muted-foreground">
            Add another repo to this group to draw dependencies between them.
          </p>
        ) : (
          <RepoDependencyGraph
            members={members}
            dependencies={value.dependencies}
            onChange={(dependencies) => onChange({ ...value, dependencies })}
          />
        ))}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
