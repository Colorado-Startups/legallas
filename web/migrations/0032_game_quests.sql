-- Adventure quest progression, append-only XP/rune events, and Entity Forge / Section 83(b) date tracking
-- (worker/routes/quests.ts). Additive and backward compatible: nothing on main reads these tables yet.

CREATE TABLE quest_progress (
  id           TEXT PRIMARY KEY CHECK (length(id) BETWEEN 2 AND 80 AND id NOT GLOB '*[^a-zA-Z0-9_-]*'),
  act          TEXT NOT NULL CHECK (act IN ('formation', 'fundraising', 'litigation')),
  region       TEXT NOT NULL CHECK (length(region) BETWEEN 2 AND 60),
  status       TEXT NOT NULL DEFAULT 'locked' CHECK (status IN ('locked', 'available', 'active', 'complete')),
  xp           INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
  started_at   TEXT CHECK (started_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', started_at) IS started_at),
  completed_at TEXT CHECK (completed_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', completed_at) IS completed_at),
  updated_by   TEXT NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 254),
  updated_at   TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at) IS updated_at)
);

CREATE TABLE quest_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', ts) IS ts),
  quest_id   TEXT NOT NULL REFERENCES quest_progress (id),
  email      TEXT NOT NULL CHECK (length(email) BETWEEN 1 AND 254),
  event_type TEXT NOT NULL CHECK (event_type IN ('unlocked', 'started', 'completed', 'rune_earned', 'note')),
  xp_delta   INTEGER NOT NULL DEFAULT 0 CHECK (xp_delta >= 0),
  detail     TEXT CHECK (detail IS NULL OR length(detail) <= 200)
);

CREATE INDEX quest_events_quest ON quest_events (quest_id, id DESC);

CREATE TABLE entity_decisions (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_path        TEXT NOT NULL CHECK (entity_path IN ('de_ccorp', 'co_pbc', 'wy_llc', 'undecided')),
  incorporation_date TEXT CHECK (incorporation_date IS NULL OR date(incorporation_date) IS incorporation_date),
  election_83b_due   TEXT CHECK (election_83b_due IS NULL OR date(election_83b_due) IS election_83b_due),
  election_83b_filed INTEGER NOT NULL DEFAULT 0 CHECK (election_83b_filed IN (0, 1)),
  registered_agent   TEXT CHECK (registered_agent IS NULL OR length(registered_agent) <= 120),
  decided_by         TEXT NOT NULL CHECK (length(decided_by) BETWEEN 1 AND 254),
  decided_at         TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', decided_at) IS decided_at)
);
