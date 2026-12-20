-- Monotonic per-company playbook rule versions (replaces the hard-coded 'v1.5' label).
-- Existing customised rules start at version 1; companies on defaults report version 0.

ALTER TABLE playbook_rules ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
