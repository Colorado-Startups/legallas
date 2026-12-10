-- The startup profile and clause decisions behind template filling (worker/startup-profile.ts). One row per save,
-- never changed or removed: the newest profile is the one in force, and the newest decision for a clause is its answer.
-- Additive and backward compatible: two new tables, one index and their append-only triggers.

CREATE TABLE startup_profiles (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  company_name             TEXT CHECK (company_name IS NULL OR length(company_name) BETWEEN 1 AND 160),
  entity_type              TEXT NOT NULL DEFAULT 'undecided' CHECK (entity_type IN ('delaware-c-corporation', 'colorado-llc', 'colorado-corporation', 'delaware-llc', 'undecided')),
  formation_date           TEXT CHECK (formation_date IS NULL OR date(formation_date) IS formation_date),
  report_month             INTEGER CHECK (report_month IS NULL OR report_month BETWEEN 1 AND 12),
  registered_agent_name    TEXT CHECK (registered_agent_name IS NULL OR length(registered_agent_name) <= 160),
  registered_agent_street  TEXT CHECK (registered_agent_street IS NULL OR length(registered_agent_street) <= 240),
  registered_agent_mailing TEXT CHECK (registered_agent_mailing IS NULL OR length(registered_agent_mailing) <= 240),
  principal_street         TEXT CHECK (principal_street IS NULL OR length(principal_street) <= 240),
  principal_mailing        TEXT CHECK (principal_mailing IS NULL OR length(principal_mailing) <= 240),
  authorized_shares        INTEGER CHECK (authorized_shares IS NULL OR authorized_shares BETWEEN 1 AND 10000000000),
  ein_status               TEXT NOT NULL DEFAULT 'not_applied' CHECK (ein_status IN ('not_applied', 'applied', 'received')),
  election_83b_due         TEXT CHECK (election_83b_due IS NULL OR date(election_83b_due) IS election_83b_due),
  election_83b_filed       INTEGER NOT NULL DEFAULT 0 CHECK (election_83b_filed IN (0, 1)),
  profile_json             TEXT NOT NULL DEFAULT '{}' CHECK (length(profile_json) <= 16384 AND json_valid(profile_json)),
  updated_by               TEXT NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 254),
  updated_at               TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at) IS updated_at)
);

CREATE TRIGGER startup_profiles_no_update BEFORE UPDATE ON startup_profiles
BEGIN
  SELECT RAISE(ABORT, 'startup_profiles is append-only');
END;

CREATE TRIGGER startup_profiles_no_delete BEFORE DELETE ON startup_profiles
BEGIN
  SELECT RAISE(ABORT, 'startup_profiles is append-only');
END;

CREATE TABLE clause_decisions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  clause_id   TEXT NOT NULL CHECK (length(clause_id) BETWEEN 2 AND 80 AND clause_id NOT GLOB '*[^a-z0-9_-]*'),
  option_key  TEXT NOT NULL CHECK (length(option_key) BETWEEN 1 AND 40 AND option_key NOT GLOB '*[^a-zA-Z0-9_-]*'),
  rationale   TEXT CHECK (rationale IS NULL OR length(rationale) <= 500),
  decided_by  TEXT NOT NULL CHECK (length(decided_by) BETWEEN 1 AND 254),
  decided_at  TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', decided_at) IS decided_at)
);

CREATE INDEX clause_decisions_latest ON clause_decisions (clause_id, id DESC);

CREATE TRIGGER clause_decisions_no_update BEFORE UPDATE ON clause_decisions
BEGIN
  SELECT RAISE(ABORT, 'clause_decisions is append-only');
END;

CREATE TRIGGER clause_decisions_no_delete BEFORE DELETE ON clause_decisions
BEGIN
  SELECT RAISE(ABORT, 'clause_decisions is append-only');
END;
