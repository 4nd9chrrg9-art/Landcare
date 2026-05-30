/**
 * milestoneService.js — Milestone tracking and period resets
 *
 * WHY this service exists:
 * Milestones are the motivational scaffolding around raw commission numbers.
 * A rep doesn't just earn commissions — they chase targets. This service owns
 * all logic for reading milestone state, marking achievements, and resetting
 * targets at quarter/year boundaries.
 *
 * Keeping milestone logic separate from commission calculation prevents
 * commissionService from becoming a god object. commissionService handles
 * "how much did this rep earn on this job?" while milestoneService handles
 * "has this rep crossed their target threshold for the period?"
 */

'use strict';

const supabase = require('../config/supabase');

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * getMilestoneStatus(repId, ledgerType, periodType, year, quarter?)
 *
 * WHY: The OPA dashboard needs to see, at a glance, how far along each rep is
 * toward their quarterly and annual targets. This function returns the raw DB
 * row plus a computed `percentAchieved` field so the caller doesn't have to
 * repeat that math everywhere.
 *
 * @param {string} repId - UUID of the rep.
 * @param {string} ledgerType - 'maintenance' | 'renewal' | 'enhancement'
 * @param {string} periodType - 'quarterly' | 'annual'
 * @param {number} year - Calendar year (e.g., 2025)
 * @param {number|null} [quarter] - Quarter 1–4. Required for quarterly; null for annual.
 * @returns {Promise<Object|null>} Milestone row with added `percentAchieved` field, or null if not found.
 */
async function getMilestoneStatus(repId, ledgerType, periodType, year, quarter = null) {
  let query = supabase
    .from('milestones')
    .select('*')
    .eq('rep_id', repId)
    .eq('ledger_type', ledgerType)
    .eq('period_type', periodType)
    .eq('year', year)
    .is('reset_at', null); // Only return active milestones (not yet rolled over)

  if (periodType === 'quarterly') {
    if (quarter == null) {
      throw new Error('getMilestoneStatus: quarter is required for periodType "quarterly".');
    }
    query = query.eq('quarter', quarter);
  } else {
    // For annual milestones, quarter must be null in the DB.
    query = query.is('quarter', null);
  }

  const { data, error } = await query.maybeSingle();

  if (error) {
    throw new Error(`getMilestoneStatus: DB error: ${error.message}`);
  }

  if (!data) return null;

  const targetAmount = parseFloat(data.target_amount);
  const achievedAmount = parseFloat(data.achieved_amount);
  const percentAchieved = targetAmount > 0
    ? parseFloat(((achievedAmount / targetAmount) * 100).toFixed(2))
    : 0;

  return {
    ...data,
    target_amount: targetAmount,
    achieved_amount: achievedAmount,
    percentAchieved,
  };
}

/**
 * checkAndMarkAchieved(milestoneId)
 *
 * WHY: We separate the "check" from the "mark" so that the check can be called
 * frequently (e.g., after every commission post) without risk of double-marking.
 * If is_achieved is already true, this is a no-op — safe to call repeatedly.
 *
 * The achieved threshold is: achieved_amount >= target_amount. We use >= rather
 * than === to handle floating-point accumulation — a rep who earns $10,000.01
 * against a $10,000 target has hit it.
 *
 * @param {string} milestoneId - UUID of the milestone to check.
 * @returns {Promise<{ marked: boolean, milestone: Object }>}
 *   marked: true if is_achieved was just flipped to true. false if already achieved or not yet there.
 */
async function checkAndMarkAchieved(milestoneId) {
  const { data: milestone, error: fetchError } = await supabase
    .from('milestones')
    .select('id, achieved_amount, target_amount, is_achieved')
    .eq('id', milestoneId)
    .single();

  if (fetchError) {
    throw new Error(`checkAndMarkAchieved: failed to fetch milestone ${milestoneId}: ${fetchError.message}`);
  }

  // Already marked — nothing to do.
  if (milestone.is_achieved) {
    return { marked: false, milestone };
  }

  const achieved = parseFloat(milestone.achieved_amount);
  const target = parseFloat(milestone.target_amount);

  if (achieved < target) {
    // Not yet reached — nothing to update.
    return { marked: false, milestone };
  }

  // Threshold crossed — mark as achieved.
  const { data: updated, error: updateError } = await supabase
    .from('milestones')
    .update({ is_achieved: true })
    .eq('id', milestoneId)
    .select()
    .single();

  if (updateError) {
    throw new Error(`checkAndMarkAchieved: failed to update milestone ${milestoneId}: ${updateError.message}`);
  }

  return { marked: true, milestone: updated };
}

/**
 * resetMilestones(repId, periodType)
 *
 * WHY: At quarter-end or year-end, milestone counters reset so reps start fresh
 * toward the next period's targets. We don't delete old milestones — that would
 * destroy historical achievement data. Instead, we:
 *   1. Stamp reset_at with the current timestamp (marks the milestone as "past").
 *   2. Zero out achieved_amount and set is_achieved to false.
 *
 * The active-milestone partial index (WHERE reset_at IS NULL) in the DB ensures
 * that reset milestones are excluded from all normal queries automatically.
 *
 * IMPORTANT: Callers are responsible for creating new milestone rows for the
 * next period after calling this function. This service only resets existing ones.
 *
 * @param {string} repId - UUID of the rep.
 * @param {string} periodType - 'quarterly' | 'annual'
 * @returns {Promise<{ resetCount: number }>} How many milestone rows were reset.
 */
async function resetMilestones(repId, periodType) {
  const now = new Date().toISOString();

  const { data, error } = await supabase
    .from('milestones')
    .update({
      achieved_amount: 0,
      is_achieved: false,
      reset_at: now,
    })
    .eq('rep_id', repId)
    .eq('period_type', periodType)
    .is('reset_at', null) // Only reset active (not-yet-reset) milestones
    .select();

  if (error) {
    throw new Error(`resetMilestones: failed to reset milestones for rep ${repId}: ${error.message}`);
  }

  return { resetCount: (data || []).length };
}

/**
 * evaluateAllMilestones(repId)
 *
 * WHY: After a commission posts, we need to check whether any of the rep's
 * milestones have just been crossed. Rather than guessing which milestone was
 * affected, we check all active ones. This is intentionally broad — a rep
 * typically has at most 6 active milestones (3 ledger types × 2 period types),
 * so the overhead is minimal.
 *
 * Returns a summary of which milestones were newly marked achieved, which were
 * already achieved, and which are still in progress. Useful for logging and
 * for triggering notifications (Phase 3).
 *
 * @param {string} repId - UUID of the rep.
 * @returns {Promise<{ evaluated: number, newlyAchieved: string[], alreadyAchieved: string[], inProgress: string[] }>}
 */
async function evaluateAllMilestones(repId) {
  const { data: milestones, error } = await supabase
    .from('milestones')
    .select('id, ledger_type, period_type, year, quarter, is_achieved')
    .eq('rep_id', repId)
    .is('reset_at', null); // Only active milestones

  if (error) {
    throw new Error(`evaluateAllMilestones: failed to fetch milestones for rep ${repId}: ${error.message}`);
  }

  if (!milestones || milestones.length === 0) {
    return { evaluated: 0, newlyAchieved: [], alreadyAchieved: [], inProgress: [] };
  }

  const newlyAchieved = [];
  const alreadyAchieved = [];
  const inProgress = [];

  for (const milestone of milestones) {
    if (milestone.is_achieved) {
      alreadyAchieved.push(milestone.id);
      continue;
    }

    const { marked } = await checkAndMarkAchieved(milestone.id);

    if (marked) {
      newlyAchieved.push(milestone.id);
    } else {
      inProgress.push(milestone.id);
    }
  }

  return {
    evaluated: milestones.length,
    newlyAchieved,
    alreadyAchieved,
    inProgress,
  };
}

module.exports = {
  getMilestoneStatus,
  checkAndMarkAchieved,
  resetMilestones,
  evaluateAllMilestones,
};
