-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 003: Create ledgers table
--
-- WHY: Ledgers aggregate a rep's earned commissions into period buckets
-- (e.g., Q1 2025, maintenance). Rather than summing the commissions table on
-- every read, we maintain a running total here — making dashboards and
-- milestone comparisons fast and consistent.
--
-- Each (rep, ledger_type, period_start) triple is unique: there is exactly one
-- ledger row per rep per category per period. The commission service upserts
-- into this table whenever a commission posts, incrementing total_earned.
--
-- Run AFTER: 002_create_jobs.sql
-- ─────────────────────────────────────────────────────────────────────────────

-- Ledger type matches job_type: a rep's earnings are bucketed by the category
-- of jobs they sold. This allows separate milestone tracking per job type
-- (e.g., a rep might hit their maintenance target but not enhancement).
CREATE TYPE ledger_type AS ENUM ('maintenance', 'renewal', 'enhancement');

CREATE TABLE IF NOT EXISTS ledgers (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- The rep whose earnings this ledger tracks.
  rep_id        UUID NOT NULL REFERENCES reps(id) ON DELETE RESTRICT,

  ledger_type   ledger_type NOT NULL,

  -- Period boundaries. Typically a quarter (Jan 1 – Mar 31) or full year.
  -- Stored as dates (not timestamps) for simplicity — period calculations
  -- work in calendar days, not clock times.
  period_start  DATE NOT NULL,
  period_end    DATE NOT NULL,

  -- Running sum of all commission_amount values posted to this ledger.
  -- Incremented atomically via UPDATE ... SET total_earned = total_earned + ?
  -- when a new commission is posted. Default 0 ensures safe initialization.
  total_earned  NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (total_earned >= 0),

  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Enforce one ledger row per rep per type per period. The UNIQUE constraint
  -- also enables ON CONFLICT DO UPDATE in the upsert pattern.
  CONSTRAINT uq_ledgers_rep_type_period UNIQUE (rep_id, ledger_type, period_start)
);

-- Primary access pattern: fetch all ledgers for a rep (dashboard/milestone checks).
CREATE INDEX IF NOT EXISTS idx_ledgers_rep_id ON ledgers(rep_id);

-- Secondary: filter by period or type within a rep's ledgers.
CREATE INDEX IF NOT EXISTS idx_ledgers_period_start ON ledgers(period_start);
CREATE INDEX IF NOT EXISTS idx_ledgers_type ON ledgers(ledger_type);

COMMENT ON TABLE ledgers IS
  'Aggregated commission earnings per rep per job type per period. '
  'One row per (rep_id, ledger_type, period_start). total_earned is '
  'incremented as commissions post — never recomputed from scratch.';

COMMENT ON COLUMN ledgers.period_start IS
  'Inclusive start of the earning period. Usually the first day of a quarter or year.';

COMMENT ON COLUMN ledgers.period_end IS
  'Inclusive end of the earning period. Usually the last day of a quarter or year.';

COMMENT ON COLUMN ledgers.total_earned IS
  'Running total of commission_amount for all commissions in this ledger period. '
  'Updated atomically on each commission post; never deleted or recalculated.';
