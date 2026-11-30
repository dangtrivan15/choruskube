-- A human node may wait up to a week; an agent or script node's timeout is its workload's
-- deadline, so it keeps the one-day cap. Mirrors ExecutorType#maxTimeoutSeconds.
ALTER TABLE public.node_definition DROP CONSTRAINT chk_timeout_seconds;

ALTER TABLE public.node_definition ADD CONSTRAINT chk_timeout_seconds CHECK (
    timeout_seconds = 0
    OR (timeout_seconds >= 60
        AND timeout_seconds <= CASE WHEN executor_type = 'human' THEN 604800 ELSE 86400 END)
);
