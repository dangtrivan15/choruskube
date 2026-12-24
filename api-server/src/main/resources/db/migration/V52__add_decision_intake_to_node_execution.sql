-- Reserved for the decision a gate takes in through its workflow; nothing reads or writes it yet.
ALTER TABLE public.node_execution ADD COLUMN decision_intake JSONB;
