-- Staged MCP sync changesets (worker/changesets.ts, mcp/tools/stage-sync.ts): an AI stages structured profile,
-- clause, and checklist updates as a pending changeset, hands off /proposals/?changeset=<id> via SEP-1036 URL
-- elicitation, and the room owner approves or rejects in /proposals/. Off while PROPOSALS_ENABLED is off.
-- Additive and backward compatible: two new tables, four indexes, and append/decide-once triggers.

CREATE TABLE mcp_changesets (
  id            TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  title         TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  summary       TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 2000),
  payload_json  TEXT NOT NULL CHECK (length(payload_json) BETWEEN 2 AND 32768 AND json_valid(payload_json)),
  proposed_by   TEXT NOT NULL CHECK (proposed_by = lower(proposed_by) AND length(proposed_by) BETWEEN 3 AND 320),
  via           TEXT CHECK (via IS NULL OR length(via) BETWEEN 1 AND 80),
  client_kind   TEXT NOT NULL CHECK (client_kind IN ('claude', 'harvey', 'microsoft', 'unknown', 'ask')),
  untrusted     INTEGER NOT NULL DEFAULT 0 CHECK (untrusted IN (0, 1)),
  created_at    TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
  expires_at    TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at AND expires_at > created_at),
  decided_by    TEXT CHECK (decided_by IS NULL OR (decided_by = lower(decided_by) AND length(decided_by) BETWEEN 3 AND 320)),
  decided_at    TEXT CHECK (decided_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', decided_at) IS decided_at),
  decision_id   TEXT UNIQUE CHECK (decision_id IS NULL OR length(decision_id) BETWEEN 1 AND 64),
  reject_reason TEXT CHECK (reject_reason IS NULL OR reject_reason IN ('not_needed', 'incorrect', 'unsafe', 'duplicate', 'other')),
  CHECK ((status = 'pending') = (decided_by IS NULL)),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL) AND (decided_by IS NULL) = (decision_id IS NULL)),
  CHECK ((status = 'rejected') = (reject_reason IS NOT NULL))
);

CREATE INDEX mcp_changesets_status_created ON mcp_changesets (status, created_at);
CREATE INDEX mcp_changesets_by_created ON mcp_changesets (proposed_by, created_at);

CREATE TABLE mcp_changeset_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', ts) IS ts),
  changeset_id TEXT NOT NULL CHECK (length(changeset_id) BETWEEN 1 AND 64),
  action       TEXT NOT NULL CHECK (action IN ('staged', 'approved', 'rejected', 'withdrawn', 'apply_failed')),
  actor_email  TEXT NOT NULL CHECK (actor_email = lower(actor_email) AND length(actor_email) BETWEEN 3 AND 320),
  via          TEXT CHECK (via IS NULL OR length(via) BETWEEN 1 AND 80),
  detail_code  TEXT CHECK (detail_code IS NULL OR (length(detail_code) BETWEEN 1 AND 40 AND detail_code NOT GLOB '*[^a-z_]*')),
  ip           TEXT,
  user_agent   TEXT CHECK (user_agent IS NULL OR length(user_agent) <= 256)
);

CREATE INDEX mcp_changeset_events_changeset ON mcp_changeset_events (changeset_id, id);
CREATE INDEX mcp_changeset_events_actor_ts ON mcp_changeset_events (actor_email, action, ts);

CREATE TRIGGER mcp_changeset_events_no_update BEFORE UPDATE ON mcp_changeset_events
BEGIN
  SELECT RAISE(ABORT, 'mcp_changeset_events is append-only');
END;

CREATE TRIGGER mcp_changeset_events_no_delete BEFORE DELETE ON mcp_changeset_events
BEGIN
  SELECT RAISE(ABORT, 'mcp_changeset_events is append-only');
END;

CREATE TRIGGER mcp_changesets_no_delete BEFORE DELETE ON mcp_changesets
BEGIN
  SELECT RAISE(ABORT, 'mcp_changesets are kept');
END;

CREATE TRIGGER mcp_changesets_fixed BEFORE UPDATE OF id, title, summary, payload_json, proposed_by, via, client_kind, untrusted, created_at, expires_at ON mcp_changesets
BEGIN
  SELECT RAISE(ABORT, 'what was staged is fixed');
END;

CREATE TRIGGER mcp_changesets_decided_once BEFORE UPDATE ON mcp_changesets WHEN OLD.status <> 'pending'
BEGIN
  SELECT RAISE(ABORT, 'changeset already decided');
END;
