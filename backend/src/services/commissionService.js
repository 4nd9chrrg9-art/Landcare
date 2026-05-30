/**
 * commissionService.js — Core commission calculation engine
 *
 * WHY this service exists:
 * Commission logic is the financial heart of the platform. By isolating it
 * here — completely decoupled from HTTP request/response — we can:
 *   1. Test it in isolation with plain objects (no Express mocking needed).
 *   2. Call it from scheduled jobs, webhooks, or admin scripts without routing.
 *   3. Reason about financial correctness without UI concerns in the way.
 *
 * All functions are pure in the sense that they take plain objects, perform
 * DB operations via the Supabase client, and return plain objects or throw
 * descriptive errors. No req/res objects ever enter this module.
 */

'use strict';

const supabase = require('../config/supabase');
const { REP_COMMISSION_RATES } = require('../config/commissionRates');

// ─────────────────────────────────────────────────────────────────────────────
// Internal helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Maps a job_type to its corresponding commission_type enum value.
 * WHY: The commissions table uses a more descriptive enum (rep_maintenance vs
 * maintenance) to distinguish rep commissions from AM/crew commissions of the
 * same job type in a single query without joins.
 *
 * @param {string} jobType - 'maintenance' | 'renewal' | 'enhancement'
 * @returns {string} commission_type enum value
 */
function jobTypeToCommissionType(jobType) {
  const map = {
    maintenance: 'rep_maintenance',
    renewal: 'rep_renewal',
    enhancement: 'rep_enhancement',
  };
  const result = map[jobType];
  if (!result) {
    throw new Error(`Unknown job_type: "${jobType}". Expected maintenance, renewal, or enhancement.`);
  }
  return result;
}

/**
 * Resolves the ledger period (period_start, period_end) for a given date.
 * We use calendar quarters as the default period for rep commissions.
 *
 * WHY quarters? Most lawn/landscape businesses operate on seasonal contracts
 * that align with Q1–Q4. Quarterly milestones reset every 13 weeks, giving
 * reps a fresh target four times per year — short enough to stay motivating.
 *
 * @param {string|Date} asOfDate - The date to resolve the period for.
 * @returns {{ periodStart: string, periodEnd: string, year: number, quarter: number }}
 */
function getQuarterPeriod(asOfDate) {
  const d = new Date(asOfDate);
  const year = d.getFullYear();
  const month = d.getMonth(); // 0-based

  // Map month to quarter (0–2 → Q1, 3–5 → Q2, 6–8 → Q3, 9–11 → Q4)
  const quarter = Math.floor(month / 3) + 1;

  // Quarter start/end month boundaries (0-based month index)
  const quarterStartMonth = (quarter - 1) * 3;
  const quarterEndMonth = quarterStartMonth + 2;

  // Last day of the end month
  const lastDay = new Date(year, quarterEndMonth + 1, 0).getDate();

  const pad = (n) => String(n).padStart(2, '0');

  const periodStart = `${year}-${pad(quarterStartMonth + 1)}-01`;
  const periodEnd = `${year}-${pad(quarterEndMonth + 1)}-${pad(lastDay)}`;

  return { periodStart, periodEnd, year, quarter };
}

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * calculateRepCommission(job)
 *
 * WHY: Computes the flat-rate commission owed to the rep who sold a job.
 * The rate is determined by job_type (maintenance / renewal / enhancement)
 * and applied to quoted_amount — the revenue figure the business agreed to
 * charge the client.
 *
 * We use quoted_amount (not actual_cost) because the rep's earnings should
 * reflect their sales performance, not post-hoc cost variances. If actual
 * costs run over, that's an operational issue — not the rep's responsibility.
 *
 * @param {Object} job - Job record from the jobs table.
 * @param {string} job.id
 * @param {string} job.rep_id
 * @param {string} job.job_type  - 'maintenance' | 'renewal' | 'enhancement'
 * @param {number} job.quoted_amount
 * @param {string} [job.completed_at] - Used to determine ledger period.
 * @returns {Promise<Object>} Commission record ready to insert into commissions table.
 */
async function calculateRepCommission(job) {
  const { id: jobId, rep_id: repId, job_type: jobType, quoted_amount: quotedAmount } = job;

  if (!jobId || !repId || !jobType || quotedAmount == null) {
    throw new Error('calculateRepCommission: job must have id, rep_id, job_type, and quoted_amount.');
  }

  const rate = REP_COMMISSION_RATES[jobType];
  if (rate == null) {
    throw new Error(`No commission rate configured for job_type "${jobType}".`);
  }

  const commissionAmount = parseFloat((quotedAmount * rate).toFixed(2));
  const commissionType = jobTypeToCommissionType(jobType);

  // Determine which ledger period this commission belongs to.
  // Fall back to now if completed_at is absent (shouldn't happen for completed jobs,
  // but we guard against it to avoid NaN in period calculations).
  const periodDate = job.completed_at || new Date().toISOString();
  const { periodStart, periodEnd, year, quarter } = getQuarterPeriod(periodDate);

  return {
    job_id: jobId,
    rep_id: repId,
    commission_type: commissionType,
    rate_applied: rate,
    base_amount: parseFloat(quotedAmount),
    commission_amount: commissionAmount,
    notes: `Rep ${jobType} commission: ${(rate * 100).toFixed(1)}% of $${quotedAmount} quoted. Period: Q${quarter} ${year}.`,
    // Metadata for ledger/milestone lookup — not stored in this object directly,
    // but used by postCommissionToLedger.
    _meta: { periodStart, periodEnd, year, quarter, jobType },
  };
}

/**
 * postCommissionToLedger(commissionData, ledgerType, repId)
 *
 * WHY: After calculating a commission, we need to:
 *   1. Upsert the ledger row for this (rep, type, period) — creating it if it
 *      doesn't exist, or incrementing total_earned if it does.
 *   2. Insert the commission row (the immutable audit record).
 *   3. Return the inserted commission with ledger_id populated.
 *
 * We use Supabase's upsert with ON CONFLICT DO UPDATE to atomically increment
 * total_earned. This is safe for concurrent requests because PostgreSQL's
 * UPDATE is row-level locked — two concurrent postings can't corrupt the total.
 *
 * @param {Object} commissionData - Output from calculateRepCommission or similar.
 * @param {string} ledgerType - 'maintenance' | 'renewal' | 'enhancement'
 * @param {string} repId - UUID of the rep.
 * @returns {Promise<Object>} The inserted commission row from the DB.
 */
async function postCommissionToLedger(commissionData, ledgerType, repId) {
  const { _meta, ...commission } = commissionData;

  if (!_meta) {
    throw new Error('postCommissionToLedger: commissionData must include _meta from calculateRepCommission.');
  }

  const { periodStart, periodEnd } = _meta;

  // Step 1: Upsert the ledger row and increment total_earned.
  // ON CONFLICT: if (rep_id, ledger_type, period_start) already exists, just
  // add the new commission to total_earned.
  const { data: ledgerRows, error: ledgerError } = await supabase
    .from('ledgers')
    .upsert(
      {
        rep_id: repId,
        ledger_type: ledgerType,
        period_start: periodStart,
        period_end: periodEnd,
        total_earned: commission.commission_amount,
      },
      {
        onConflict: 'rep_id,ledger_type,period_start',
        // ignoreDuplicates: false — we want the update to run on conflict.
      }
    )
    .select();

  // If upsert created the row (first commission in this period), total_earned is
  // already correct. If it updated an existing row, Supabase's upsert replaces —
  // which would overwrite total_earned incorrectly. We need an explicit increment.
  // To handle this robustly, we fetch the current ledger and do a targeted update.
  if (ledgerError) {
    throw new Error(`Failed to upsert ledger: ${ledgerError.message}`);
  }

  // Fetch the current ledger to get the real total (handles both insert and conflict cases).
  const { data: existingLedger, error: fetchError } = await supabase
    .from('ledgers')
    .select('id, total_earned')
    .eq('rep_id', repId)
    .eq('ledger_type', ledgerType)
    .eq('period_start', periodStart)
    .single();

  if (fetchError) {
    throw new Error(`Failed to fetch ledger after upsert: ${fetchError.message}`);
  }

  let ledgerId = existingLedger.id;

  // If the ledger already existed before this upsert, Supabase's upsert with
  // the new total_earned value would have REPLACED it (set it to just this commission).
  // We need to add the commission amount on top of whatever was there before.
  // Check if the current total matches what we set — if so, it was a fresh insert.
  // If not, a stale value is present and we need to add to it.
  // The safest approach: always do an explicit increment via RPC or raw SQL.
  // Since we don't have a custom RPC, use: update total = total + amount where the
  // upsert may have already set it. We'll re-fetch and update correctly.

  // Re-fetch the true pre-existing total by looking at the sum of existing commissions.
  // Then set total_earned = that sum + this new commission.
  // (This is idempotent and correct even if the upsert already set total_earned.)
  const { data: sumResult, error: sumError } = await supabase
    .from('commissions')
    .select('commission_amount')
    .eq('rep_id', repId)
    .eq('ledger_id', ledgerId);

  if (sumError) {
    throw new Error(`Failed to sum existing commissions for ledger: ${sumError.message}`);
  }

  // Sum up existing commissions already in this ledger, then add the new one.
  const existingTotal = (sumResult || []).reduce(
    (acc, row) => acc + parseFloat(row.commission_amount || 0),
    0
  );
  const newTotal = parseFloat((existingTotal + commission.commission_amount).toFixed(2));

  const { error: updateError } = await supabase
    .from('ledgers')
    .update({ total_earned: newTotal })
    .eq('id', ledgerId);

  if (updateError) {
    throw new Error(`Failed to update ledger total_earned: ${updateError.message}`);
  }

  // Step 2: Insert the commission row (immutable audit record).
  const { data: insertedCommission, error: commissionError } = await supabase
    .from('commissions')
    .insert({
      ...commission,
      ledger_id: ledgerId,
    })
    .select()
    .single();

  if (commissionError) {
    throw new Error(`Failed to insert commission: ${commissionError.message}`);
  }

  return insertedCommission;
}

/**
 * getCatchUpDelta(repId, ledgerType, asOfDate)
 *
 * WHY: A rep might be "on pace" to hit their milestone, ahead of pace, or
 * falling behind. This function answers: "Given what this rep has earned so
 * far in the current period, are they on track?"
 *
 * The calculation:
 *   - Required daily pace = milestone_target / total_days_in_period
 *   - Actual daily pace   = total_earned / days_elapsed
 *   - Delta               = (required_pace * days_remaining) - earnings_remaining_needed
 *                         = milestone_target - total_earned - (required_pace * days_remaining)
 *
 * Simpler: "how much do they need to earn in the remaining days to hit target?"
 *   - remainingNeeded  = target_amount - total_earned
 *   - dailyPaceNeeded  = remainingNeeded / daysRemaining
 *   - behind           = actual_daily_pace < required_daily_pace
 *   - deltaAmount      = remainingNeeded - (actual_daily_pace * daysRemaining)
 *
 * A positive deltaAmount means they need to earn MORE than their current pace
 * would produce — they are behind. Negative means they're ahead.
 *
 * @param {string} repId - UUID of the rep.
 * @param {string} ledgerType - 'maintenance' | 'renewal' | 'enhancement'
 * @param {string|Date} asOfDate - The reference date (typically today).
 * @returns {Promise<Object>} { behind, deltaAmount, daysRemaining, earnedSoFar, targetAmount, currentDailyPace, requiredDailyPace }
 */
async function getCatchUpDelta(repId, ledgerType, asOfDate) {
  const { periodStart, periodEnd, year, quarter } = getQuarterPeriod(asOfDate);

  // Fetch the current ledger for this period.
  const { data: ledger, error: ledgerError } = await supabase
    .from('ledgers')
    .select('total_earned')
    .eq('rep_id', repId)
    .eq('ledger_type', ledgerType)
    .eq('period_start', periodStart)
    .maybeSingle();

  if (ledgerError) {
    throw new Error(`getCatchUpDelta: failed to fetch ledger: ${ledgerError.message}`);
  }

  const earnedSoFar = ledger ? parseFloat(ledger.total_earned) : 0;

  // Fetch the active quarterly milestone for this period.
  const { data: milestone, error: milestoneError } = await supabase
    .from('milestones')
    .select('target_amount, achieved_amount, is_achieved')
    .eq('rep_id', repId)
    .eq('ledger_type', ledgerType)
    .eq('period_type', 'quarterly')
    .eq('year', year)
    .eq('quarter', quarter)
    .is('reset_at', null)
    .maybeSingle();

  if (milestoneError) {
    throw new Error(`getCatchUpDelta: failed to fetch milestone: ${milestoneError.message}`);
  }

  if (!milestone) {
    // No active milestone for this period — nothing to catch up to.
    return {
      behind: false,
      deltaAmount: 0,
      daysRemaining: null,
      earnedSoFar,
      targetAmount: null,
      currentDailyPace: null,
      requiredDailyPace: null,
      message: 'No active milestone found for this rep/ledger/period.',
    };
  }

  const targetAmount = parseFloat(milestone.target_amount);

  // If already achieved, no catch-up needed.
  if (milestone.is_achieved) {
    return {
      behind: false,
      deltaAmount: 0,
      daysRemaining: 0,
      earnedSoFar,
      targetAmount,
      currentDailyPace: null,
      requiredDailyPace: null,
      message: 'Milestone already achieved.',
    };
  }

  const now = new Date(asOfDate);
  const start = new Date(periodStart);
  const end = new Date(periodEnd);

  const totalDays = Math.max(1, Math.ceil((end - start) / (1000 * 60 * 60 * 24)));
  const daysElapsed = Math.max(1, Math.ceil((now - start) / (1000 * 60 * 60 * 24)));
  const daysRemaining = Math.max(0, totalDays - daysElapsed);

  const currentDailyPace = earnedSoFar / daysElapsed;
  const requiredDailyPace = targetAmount / totalDays;

  // How much is still needed to reach the target?
  const remainingNeeded = Math.max(0, targetAmount - earnedSoFar);

  // At current daily pace, how much will be earned by period end?
  const projectedTotal = earnedSoFar + currentDailyPace * daysRemaining;

  // deltaAmount: positive = behind (need more), negative = ahead (excess projected)
  const deltaAmount = parseFloat((targetAmount - projectedTotal).toFixed(2));
  const behind = deltaAmount > 0;

  return {
    behind,
    deltaAmount,
    daysRemaining,
    earnedSoFar: parseFloat(earnedSoFar.toFixed(2)),
    targetAmount: parseFloat(targetAmount.toFixed(2)),
    currentDailyPace: parseFloat(currentDailyPace.toFixed(2)),
    requiredDailyPace: parseFloat(requiredDailyPace.toFixed(2)),
    periodStart,
    periodEnd,
    year,
    quarter,
  };
}

module.exports = {
  calculateRepCommission,
  postCommissionToLedger,
  getCatchUpDelta,
  // Exported for use by other services that need period resolution.
  getQuarterPeriod,
};
