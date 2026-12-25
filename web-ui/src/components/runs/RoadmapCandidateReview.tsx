import { useState } from "react";
import { LayoutList, Workflow } from "lucide-react";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import RoadmapCandidateBreakdown from "./RoadmapCandidateBreakdown";
import RoadmapCandidateGraph from "./RoadmapCandidateGraph";
import type { RoadmapCandidatesDocument } from "@/lib/types";

type View = "cards" | "graph";

interface Props {
  value: RoadmapCandidatesDocument;
  onChange: (next: RoadmapCandidatesDocument) => void;
}

/**
 * The reviewer's roadmap-proposal editor with two synchronized views over one
 * document: the graph (structure + dependency-edge editing), which it opens on,
 * and the card breakdown (ticket-field editing). Both receive the same
 * `value`/`onChange`, so an edit in either is visible in the other on toggle.
 */
export default function RoadmapCandidateReview({ value, onChange }: Props) {
  const [view, setView] = useState<View>("graph");

  return (
    <div data-testid="roadmap-candidate-review" className="space-y-2">
      <SegmentedControl
        aria-label="Proposal view"
        value={view}
        onValueChange={setView}
        options={[
          {
            value: "cards",
            label: (
              <>
                <LayoutList aria-hidden />
                Cards
              </>
            ),
            "data-testid": "candidate-view-cards",
          },
          {
            value: "graph",
            label: (
              <>
                <Workflow aria-hidden />
                Graph
              </>
            ),
            "data-testid": "candidate-view-graph",
          },
        ]}
      />

      {view === "cards" ? (
        <RoadmapCandidateBreakdown value={value} onChange={onChange} />
      ) : (
        <RoadmapCandidateGraph value={value} onChange={onChange} />
      )}
    </div>
  );
}
