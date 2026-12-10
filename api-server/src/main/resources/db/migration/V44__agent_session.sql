-- A warm agent pod outlives its node and serves the next node of the same run; this row is the
-- registry of those pods. `starting` is reserved and unused: the first node arrives mounted.
CREATE TABLE public.agent_session (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workflow_run_id uuid NOT NULL,
    launch_spec text NOT NULL,
    pod_name text,
    state text NOT NULL,
    hello boolean DEFAULT false NOT NULL,
    bound_node_execution_id uuid,
    work jsonb,
    work_acknowledged boolean DEFAULT false NOT NULL,
    work_secret_hash text,
    token_hash text NOT NULL,
    last_seen_at timestamp with time zone NOT NULL,
    idle_since timestamp with time zone,
    deadline_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    CONSTRAINT agent_session_pkey PRIMARY KEY (id),
    CONSTRAINT agent_session_state_check CHECK (state IN ('starting', 'busy', 'cleaning', 'idle', 'ended')),
    CONSTRAINT agent_session_workflow_run_fk FOREIGN KEY (workflow_run_id)
        REFERENCES public.workflow_run (id) ON DELETE CASCADE
);

CREATE INDEX idx_agent_session_run_state ON public.agent_session (workflow_run_id, state);
CREATE INDEX idx_agent_session_bound_exec ON public.agent_session (bound_node_execution_id);
