-- The Tasks a Story run's plan approval listed for deletion when it was clicked, as a JSON array
-- of Task ids. The seed deletes only these; null means no list was recorded, and nothing is deleted.
ALTER TABLE public.gate_stamp ADD COLUMN story_task_deletions JSONB;
