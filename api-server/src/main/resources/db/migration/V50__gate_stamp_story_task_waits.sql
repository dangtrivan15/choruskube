-- The edges a Story run's plan approval confirmed it may delete with the Tasks it lists: work outside
-- the Story that waits on one of them, as a JSON array of dependency ids. A listed Task with an outside
-- wait not in it is kept; null confirms none.
ALTER TABLE public.gate_stamp ADD COLUMN story_task_waits JSONB;
