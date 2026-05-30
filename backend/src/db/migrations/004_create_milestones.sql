-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 004: Create milestones table
--
-- WHY: Milestones are performance targets — dollar thresholds a rep must reach
-- within a quarter or year in a given ledger type. The milestone system drives
-- the "catch-up delta" feature (how far behind pace is the rep?) and triggers
-- achievement recognition when thresholds are crossed.
--
-- Milestones are reset at period rollover (quarter or year end): achieved_amount
-- goes back to 0, is_achieved → false, and reset_at is stamped. Historical
-- achieved milestones remain in the commissions table via milestone_id FK.
--
-- Run AFTER: 003_create_ledgers.sql
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TYPE period_type AS ENUM ('quarterly', 'annual');

CREATE TABLE IF NOT EXISTS milestones (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- The rep this milestone belongs to.
  rep_id           UUID NOT NULL REFERENCES reps(id) ON DELETE RESTRICT,

  -- Which category of earning this milestone tracks.
  -- Matches the ledger_type enum so milestone ↔ ledger comparisons are type-safe.
  ledger_type      ledger_type NOT NULL,

  -- Whether this is a quarterly target or a full-year target.
  -- Both can exist simultaneously for the same rep + ledger_type.
  period_type      period_type NOT NULL,

  -- Calendar year the milestone applies to (e.g., 2025).
  year             INTEGER NOT NULL CHECK (year >= 2020 AND year <= 2100),

  -- Quarter number (1–4). NULL for annual milestones.
  -- A CHECK constraint enforces consistency: quarterly milestones must have a
  -- quarter; annual milestones must not.
  quarter          INTEGER CHECK (quarter >= 1 AND quarter <= 4),

  -- The dollar amount the rep must reach to achieve this milestone.
  target_amount    NUMERIC(12, 2) NOT NULL CHECK (target_amount > 0),

  -- Running total of earnings credited toward this milestone.
  -- Sourced from ledger total_earned snapshots or commission postings.
  achieved_amount  NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (achieved_amount >= 0),

  -- Set to true by checkAndMarkAchieved() when achieved_amount >= target_amount.
  -- Remains true even after the period ends (historical record of achievement).
  is_achieved      BOOLEAN NOT NULL DEFAULT FALSE,

  -- Stamped when milestoneService.resetMilestones() runs at period rollover.
  -- NULL means the milestone has never been reset (it is a current/live milestone).
  reset_at         TIMESTAMPTZ,

  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Enforce logical consistency: quarterly milestones must have a quarter value.
  CONSTRAINT chk_milestone_quarter_required
    CHECK (
      (period_type = 'quarterly' AND quarter IS NOT NULL) OR
      (period_type = 'annual'    AND quarter IS NULL)
    )
);

-- Primary: fetch all milestones for a rep (evaluateAllMilestones).
CREATE INDEX IF NOT EXISTS idx_milestones_rep_id ON milestones(rep_id);

-- Secondary: filter by period type and year for rollover resets.
CREATE INDEX IF NOT EXISTS idx_milestones_period_type ON milestones(period_type);
CREATE INDEX IF NOT EXISTS idx_milestones_year_quarter ON milestones(year, quarter);

-- Partial index for fast "active (not yet reset) milestone" queries.
CREATE INDEX IF NOT EXISTS idx_milestones_active
  ON milestones(rep_id, ledger_type, period_type, year, quarter)
  WHERE reset_at IS NULL;

COMMENT ON TABLE milestones IS
  'Performance targets (quarterly or annual) per rep per ledger type. '
  'achieved_amount increments as commissions post; is_achieved flips when '
  'target is reached. Reset at period rollover, preserving history.';

COMMENT ON COLUMN milestones.quarter IS
  'Quarter number 1–4. NULL for annual milestones. Enforced by chk_milestone_quarter_required.';

COMMENT ON COLUMN milestones.reset_at IS
  'Timestamp of last milestone reset (period rollover). NULL = active, not yet reset.';

COMMENT ON COLUMN milestones.achieved_amount IS
  'Running total credited toward this milestone target. Reset to 0 at period rollover.';
