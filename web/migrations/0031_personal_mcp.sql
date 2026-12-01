-- Personal MCP bearer tokens stored hashed in D1 (mcp/tokens.ts) so local, CLI, and open-weight AI clients can
-- connect cleanly without browser OAuth redirects when approved by a member.
-- Additive and backward compatible: one new table and index; nothing on main reads it yet.

CREATE TABLE mcp_tokens (
  id           TEXT PRIMARY KEY CHECK (length(id) BETWEEN 8 AND 64 AND id NOT GLOB '*[^0-9A-Za-z_-]*'),
  member_email TEXT NOT NULL REFERENCES members (email) ON DELETE CASCADE CHECK (member_email = lower(member_email) AND length(member_email) BETWEEN 3 AND 254),
  label        TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  client_name  TEXT NOT NULL CHECK (length(client_name) BETWEEN 1 AND 80),
  token_hash   TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  token_prefix TEXT NOT NULL CHECK (length(token_prefix) BETWEEN 8 AND 20 AND token_prefix GLOB 'lgl_*'),
  can_propose  INTEGER NOT NULL DEFAULT 0 CHECK (can_propose IN (0, 1)),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
  last_used_at TEXT CHECK (last_used_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', last_used_at) IS last_used_at),
  expires_at   TEXT CHECK (expires_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at AND expires_at >= created_at)),
  revoked_at   TEXT CHECK (revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ', revoked_at) IS revoked_at AND revoked_at >= created_at))
);

CREATE INDEX mcp_tokens_member ON mcp_tokens (member_email, revoked_at, created_at DESC);
