-- Status list mirrors WorkflowRunStatusGroups.TERMINAL.
DROP INDEX IF EXISTS uq_workflow_run_one_live_per_task;
CREATE UNIQUE INDEX uq_workflow_run_one_live_per_task
    ON workflow_run (task_id)
    WHERE task_id IS NOT NULL
      AND deleted_at IS NULL
      AND status NOT IN ('completed', 'failed', 'cancelled', 'blocked');
