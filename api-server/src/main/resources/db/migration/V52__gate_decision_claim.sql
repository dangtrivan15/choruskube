-- One row per decision claimed on a gate, keyed by the caller's claim id: a repeat of the same id
-- answers with this row instead of claiming the gate again. outcome 'decided' moved the gate to
-- running; 'finalizing' recorded the approval approval_id names.
CREATE TABLE public.gate_decision_claim (
    node_execution_id UUID NOT NULL REFERENCES public.node_execution(id) ON DELETE CASCADE,
    claim_id TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('decided', 'finalizing')),
    decision TEXT NOT NULL,
    result TEXT,
    attachment_refs TEXT,
    approval_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (node_execution_id, claim_id)
);
