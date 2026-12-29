-- Atomic single-use replay protection for room-to-MCP ML-DSA-65 handoff assertions (PQ-Auth-3).
CREATE TABLE IF NOT EXISTS mcp_handoff_jtis (
  jti TEXT PRIMARY KEY,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_handoff_jtis_expires_at ON mcp_handoff_jtis (expires_at);
