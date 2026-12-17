-- Check publication against the policy at the instant each operation lands.
CREATE INDEX ops_incoming_policy ON ops(repo_id, epoch, entity_id, seq DESC)
  WHERE entity = 'setting' AND entity_id GLOB 'incoming.config.*';
