-- D1: non-authoritative, rebuildable projections of coordinator event streams.
-- Authority remains in Durable Object SQLite; this database can be dropped and re-projected.
CREATE TABLE IF NOT EXISTS events_projection (
  event_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  stream_seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  day TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  actor_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_proj_project_day ON events_projection(project_id, day, type);
CREATE INDEX IF NOT EXISTS idx_proj_stream ON events_projection(project_id, stream_seq);
CREATE TABLE IF NOT EXISTS event_inbox (
  consumer TEXT NOT NULL,
  event_id TEXT NOT NULL,
  processed_at TEXT NOT NULL,
  PRIMARY KEY (consumer, event_id)
);
CREATE TABLE IF NOT EXISTS evidence_records (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  environment TEXT NOT NULL,
  source_commit TEXT,
  report_ref TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('PASSED','FAILED','BLOCKED','NOT_RUN')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_evidence_req ON evidence_records(requirement_id, created_at);
