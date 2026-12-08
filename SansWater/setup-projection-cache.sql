-- Run in the Supabase SQL Editor as project admin. This table is disposable.
BEGIN;
CREATE TABLE IF NOT EXISTS depot_private.projection_cache (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  store_id text NOT NULL,
  layout_key text NOT NULL,
  revision bigint NOT NULL CHECK (revision >= 0),
  snapshot bytea NOT NULL CHECK (octet_length(snapshot) <= 8388608)
);
ALTER TABLE depot_private.projection_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON depot_private.projection_cache FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON depot_private.projection_cache TO depot_runtime;
DROP POLICY IF EXISTS backend_projection_cache ON depot_private.projection_cache;
CREATE POLICY backend_projection_cache ON depot_private.projection_cache
  TO depot_runtime USING (true) WITH CHECK (true);
COMMIT;
