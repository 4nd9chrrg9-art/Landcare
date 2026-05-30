-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 005: Create commissions table
--
-- WHY: Commissions are the immutable audit trail of every payout event. Unlike
-- ledgers (which aggregate) and milestones (which track progress), commission
-- rows are never updated after creation — they record exactly what was paid,
-- to whom, at what rate, and why. This supports reconciliation, disputes, and
-- historical reporting regardless of future rate changes.
--
-- Each commission row links back to the job that triggered it, the rep who
-- earned it, and optionally the ledger it was posted to and the milestone it
-- contributed toward.
--
-- Run AFTER: 004_create_milestones.sql
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TYPE commission_type AS ENUM (
  'rep_maintenance',   -- Rep flat-rate commission on a maintenance job
  'rep_renewal',       -- Rep flat-rate commission on a renewal job
  'rep_enhancement',   -- Rep flat-rate commission on an enhancement job
  'am_performance',    -- AM margin-based commission
  'crew_savings'       -- Crew savings bonus (actual < estimated cost)
);

CREATE TABLE IF NOT EXISTS commissions (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- The job that generated this commission. RESTRICT prevents deleting jobs
  -- that have posted commissions — those are financial records.
  job_id           UUID NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,

  -- The rep (or AM, or crew member) who earned this commission.
  rep_id           UUID NOT NULL REFERENCES reps(id) ON DELETE RESTRICT,

  -- Distinguishes what kind of payout this is. Determines which ledger and
  -- milestone bucket the amount is credited to.
  commission_type  commission_type NOT NULL,

  -- The percentage rate that was applied (stored as a decimal, e.g., 0.08 = 8%).
  -- Stored here even though the rate lives in commissionRates.js, because rates
  -- can change over time — this preserves the exact rate used for this payout.
  rate_applied     NUMERIC(6, 4) NOT NULL CHECK (rate_applied >= 0 AND rate_applied <= 1),

  -- The dollar amount the rate was applied to.
  -- For rep commissions: quoted_amount. For AM: quoted_amount (margin applied separately).
  -- For crew savings: the savings delta (estimated_cost - actual_cost).
  base_amount      NUMERIC(12, 2) NOT NULL CHECK (base_amount >= 0),

  -- The final payout: rate_applied * base_amount (computed in application layer).
  -- Stored here to lock in the exact figure even if base_amount or rate changes.
  commission_amount NUMERIC(12, 2) NOT NULL CHECK (commission_amount >= 0),

  -- The ledger period this commission was credited to. NULL only if the commission
  -- type doesn't map to a standard ledger (rare edge case — should generally be set).
  ledger_id        UUID REFERENCES ledgers(id) ON DELETE SET NULL,

  -- The milestone this commission contributed toward, if any. NULL when no active
  -- milestone exists for this rep + ledger_type + period. Set by the commission
  -- service after evaluateAllMilestones() determines the relevant milestone.
  milestone_id     UUID REFERENCES milestones(id) ON DELETE SET NULL,

  -- Human-readable explanation of any special calculation logic, overrides, or
  -- edge cases. Useful for OPA audit review.
  notes            TEXT,

  -- Immutable creation timestamp. Commissions are never updated — append only.
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Primary: fetch all commissions for a rep (the main dashboard query).
CREATE INDEX IF NOT EXISTS idx_commissions_rep_id ON commissions(rep_id);

-- Secondary: filter by job (used when recalculating or auditing a specific job).
CREATE INDEX IF NOT EXISTS idx_commissions_job_id ON commissions(job_id);

-- Tertiary: filter by ledger (used in ledger summary endpoint).
CREATE INDEX IF NOT EXISTS idx_commissions_ledger_id ON commissions(ledger_id);

-- For milestone contribution queries.
CREATE INDEX IF NOT EXISTS idx_commissions_milestone_id ON commissions(milestone_id);

-- Time-series queries (report by date range).
CREATE INDEX IF NOT EXISTS idx_commissions_created_at ON commissions(created_at);

COMMENT ON TABLE commissions IS
  'Immutable audit log of every commission payout. One row per commission event. '
  'Never updated after creation — append only. Supports reconciliation and disputes.';

COMMENT ON COLUMN commissions.rate_applied IS
  'The commission rate in effect at calculation time, stored as a decimal (0.08 = 8%). '
  'Preserved here because business rates change seasonally.';

COMMENT ON COLUMN commissions.base_amount IS
  'The dollar figure the rate was applied to. Varies by commission_type: '
  'quoted_amount for rep/AM commissions; savings delta for crew_savings.';

COMMENT ON COLUMN commissions.commission_amount IS
  'Final payout: rate_applied × base_amount. Locked at creation time.';

COMMENT ON COLUMN commissions.notes IS
  'Optional free-text explanation for OPA audits — e.g., "AM rate reduced due to '
  'margin recalculation after material cost adjustment on job #XYZ".';
