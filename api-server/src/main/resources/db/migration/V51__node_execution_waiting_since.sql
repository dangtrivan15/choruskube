-- Stamped when a human gate opens; separate from started_at so a person's wait never counts as node duration.
ALTER TABLE node_execution ADD COLUMN waiting_since TIMESTAMPTZ;
