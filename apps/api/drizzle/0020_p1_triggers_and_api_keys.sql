-- Sprint 2 (P1): Declarative Trigger Cooldowns & Least-Privilege API Key Role Ceilings

ALTER TABLE ontology_triggers
  ADD COLUMN cooldown_days INTEGER;

ALTER TABLE api_keys
  ADD COLUMN acting_role TEXT;

ALTER TABLE api_keys
  ADD COLUMN acting_rep_code TEXT;
