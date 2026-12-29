-- Scoped sync bearer tokens (PQ-Auth-2): replaces Cloudflare Access Service Auth on /api/sync/*.
-- Additive only: adds nullable token_hash (SHA-256 hex of raw scoped bearer token) and scope
-- column to sync_tokens. Existing rows without token_hash fail closed until provisioned with a
-- bearer token hash. Never stores raw bearer tokens.
ALTER TABLE sync_tokens ADD COLUMN token_hash TEXT CHECK (token_hash IS NULL OR length(token_hash) = 64);
ALTER TABLE sync_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT 'sync' CHECK (scope IN ('sync'));
CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_tokens_token_hash ON sync_tokens (token_hash) WHERE token_hash IS NOT NULL;
