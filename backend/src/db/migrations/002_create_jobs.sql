-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 002: Create jobs table
--
-- WHY: Jobs are the atomic unit of revenue in the business. Every commission,
-- AM performance payout, and crew savings bonus traces back to a job record.
-- The table captures both the sale (quoted_amount, rep_id) and the execution
-- (actual_cost, crew_id, completed_at), allowing the commission engine to
-- compute profitability and determine payouts at completion time.
--
-- Run AFTER: 001_create_reps.sql
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TYPE job_type AS ENUM ('maintenance', 'renewal', 'enhancement');

CREATE TYPE job_status AS ENUM ('quoted', 'scheduled', 'in_progress', 'completed', 'cancelled');

CREATE TABLE IF NOT EXISTS jobs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- The rep who sold/owns this job. Required — every job must have an owner.
  rep_id          UUID NOT NULL REFERENCES reps(id) ON DELETE RESTRICT,

  -- Optional AM assigned to this job. AMs earn performance commissions based
  -- on the job's margin %, so this must be set before commission calculation.
  am_id           UUID REFERENCES reps(id) ON DELETE SET NULL,

  -- Optional crew assigned. Crew earns savings bonuses when actual < estimated.
  crew_id         UUID REFERENCES reps(id) ON DELETE SET NULL,

  job_type        job_type NOT NULL,

  status          job_status NOT NULL DEFAULT 'quoted',

  -- The price quoted to the client. Rep commission is calculated on this amount.
  quoted_amount   NUMERIC(12, 2) NOT NULL CHECK (quoted_amount >= 0),

  -- Estimated cost of labor + materials at time of job creation.
  -- Used as the baseline for crew savings bonus calculation.
  estimated_cost  NUMERIC(12, 2) NOT NULL CHECK (estimated_cost >= 0),

  -- Actual cost recorded when the job is completed. NULL until then.
  -- When actual_cost < estimated_cost, crew savings bonus is triggered.
  actual_cost     NUMERIC(12, 2) CHECK (actual_cost >= 0),

  -- Computed margin percentage: (quoted_amount - actual_cost) / quoted_amount
  -- Populated by the application layer when actual_cost is recorded at completion.
  -- Stored (not computed as a generated column) so we can query it efficiently
  -- and because the formula requires actual_cost which is nullable until completion.
  margin_percent  NUMERIC(6, 4) CHECK (margin_percent >= -1 AND margin_percent <= 1),

  -- Calendar date the job is scheduled/performed. Separate from created_at
  -- because jobs may be created weeks before they're scheduled.
  job_date        DATE NOT NULL,

  -- Timestamp when status changed to 'completed'. Triggers commission calculation.
  completed_at    TIMESTAMPTZ,

  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Commission queries frequently filter by rep and date range.
CREATE INDEX IF NOT EXISTS idx_jobs_rep_id ON jobs(rep_id);
CREATE INDEX IF NOT EXISTS idx_jobs_am_id ON jobs(am_id);
CREATE INDEX IF NOT EXISTS idx_jobs_crew_id ON jobs(crew_id);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_job_date ON jobs(job_date);
CREATE INDEX IF NOT EXISTS idx_jobs_completed_at ON jobs(completed_at);

COMMENT ON TABLE jobs IS
  'Core job records linking sales, execution, and profitability for commission calculation.';

COMMENT ON COLUMN jobs.margin_percent IS
  'Stored as a decimal fraction (e.g., 0.35 = 35%). Computed by the app at '
  'completion time: (quoted_amount - actual_cost) / quoted_amount. '
  'NULL until job is completed and actual_cost is recorded.';

COMMENT ON COLUMN jobs.estimated_cost IS
  'Pre-job cost estimate used as savings baseline. Set at job creation. '
  'Not updated after completion — preserves the original estimate for accurate '
  'savings bonus calculation.';
