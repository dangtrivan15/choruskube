-- Set at gate open on a gate whose decisions arrive as a Workflow Update; a null gate is decided by signal.
ALTER TABLE public.node_execution ADD COLUMN decision_intake JSONB;
