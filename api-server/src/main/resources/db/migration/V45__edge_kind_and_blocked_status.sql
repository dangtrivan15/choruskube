CREATE TYPE edge_kind AS ENUM ('forward', 'send_back', 'escalate', 're_route', 'end');
-- NULL: an edge written before kinds were declared; the executor and run start refuse its template version.
ALTER TABLE template_edge ADD COLUMN kind edge_kind NULL;
-- Not used in this file: Postgres cannot use an enum value in the transaction that adds it.
ALTER TYPE workflow_run_status ADD VALUE IF NOT EXISTS 'blocked';
ALTER TABLE workflow_run ADD COLUMN edge_states jsonb NULL;
