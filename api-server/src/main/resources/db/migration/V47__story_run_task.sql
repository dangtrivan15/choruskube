CREATE TYPE story_task_state AS ENUM ('planned', 'started', 'built', 'merged');

CREATE TABLE story_run_task (
    run_id     uuid             NOT NULL REFERENCES workflow_run(id) ON DELETE CASCADE,
    task_id    uuid             NOT NULL REFERENCES task(id) ON DELETE CASCADE,
    state      story_task_state NOT NULL DEFAULT 'planned',
    branches   jsonb            NOT NULL DEFAULT '[]',
    note       text             NULL,
    updated_at timestamptz      NOT NULL DEFAULT now(),
    PRIMARY KEY (run_id, task_id));
CREATE INDEX idx_story_run_task_task_id ON story_run_task (task_id);

-- Two live runs of one Story would build its story branch twice.
-- Status list mirrors WorkflowRunStatusGroups.TERMINAL.
CREATE UNIQUE INDEX uq_workflow_run_one_live_per_story
    ON workflow_run (story_id)
    WHERE story_id IS NOT NULL AND task_id IS NULL AND deleted_at IS NULL
      AND status NOT IN ('completed', 'failed', 'cancelled', 'blocked');

-- in_progress Tasks whose latest run finished go back to backlog
UPDATE task t SET status = 'backlog', updated_at = now()
WHERE t.status = 'in_progress'
  AND (SELECT r.status FROM workflow_run r
       WHERE r.task_id = t.id AND r.deleted_at IS NULL
       ORDER BY r.created_at DESC, r.id DESC LIMIT 1)
      IN ('completed', 'failed', 'cancelled', 'blocked');
