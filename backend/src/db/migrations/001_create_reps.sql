-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 001: Create reps table
--
-- WHY: Every commission, job, ledger, and milestone belongs to a "rep" —
-- the business's internal term for any platform user. This table is the
-- authoritative record of users and their roles, separate from Supabase's
-- auth.users which only stores credentials. Keeping role logic here (not in
-- auth metadata) allows the backend to enforce role-based access without
-- depending on Supabase's auth schema structure.
-- ─────────────────────────────────────────────────────────────────────────────

-- Role enum: matches the six user roles defined in the business requirements.
-- Using an enum (not a text column) enforces valid values at the DB level,
-- preventing data integrity issues from typos in application code.
CREATE TYPE rep_role AS ENUM ('owner', 'opa', 'am', 'lmm', 'rep', 'crew');

CREATE TABLE IF NOT EXISTS reps (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Links to the Supabase auth user. One-to-one: each auth user is exactly
  -- one rep. Nullable during initial setup (e.g., owner creates a rep slot
  -- before the user has accepted their invitation).
  user_id     UUID REFERENCES auth.users(id) ON DELETE SET NULL,

  name        TEXT NOT NULL,

  role        rep_role NOT NULL,

  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for fast lookup by Supabase auth user ID (used in auth middleware
-- to resolve req.user → rep record on every authenticated request).
CREATE INDEX IF NOT EXISTS idx_reps_user_id ON reps(user_id);

-- Index for filtering reps by role (used in OPA dashboards and reporting).
CREATE INDEX IF NOT EXISTS idx_reps_role ON reps(role);

COMMENT ON TABLE reps IS
  'Internal user profiles with business roles. Linked 1:1 to Supabase auth.users.';

COMMENT ON COLUMN reps.user_id IS
  'FK to auth.users. SET NULL on delete to preserve historical commission records '
  'when a user account is removed.';

COMMENT ON COLUMN reps.role IS
  'Business role governing commission eligibility and dashboard access.';
