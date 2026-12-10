-- A run created before runtime selection ran Claude Code, the only runtime then; without these inputs
-- its next agent node fails with NoAgentRuntime. The values match the claude-code entry in
-- application.properties, and the guard keeps a run that already names a runtime untouched.
UPDATE public.workflow_run
   SET inputs = inputs || '{"runtime": "claude-code", "model_vendor": "anthropic"}'::jsonb
 WHERE NOT inputs ? 'runtime';
