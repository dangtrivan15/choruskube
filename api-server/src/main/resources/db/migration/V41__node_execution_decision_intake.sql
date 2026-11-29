-- 'update': the gate was opened by workflow code that takes its decision as a Workflow Update and
-- the gate-open answer confirmed it; NULL: the gate takes its decision by signal.
ALTER TABLE public.node_execution ADD COLUMN decision_intake TEXT;
ALTER TABLE public.node_execution ADD CONSTRAINT node_execution_decision_intake_check
    CHECK (decision_intake IS NULL OR decision_intake = 'update');
