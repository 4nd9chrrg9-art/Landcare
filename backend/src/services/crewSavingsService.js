'use strict';

const supabase = require('../config/supabase');
const { CREW_SAVINGS_BONUS_RATE } = require('../config/commissionRates');

/**
 * Determine whether a completed job qualifies for a crew savings bonus,
 * and compute the bonus amount if so.
 *
 * WHY a separate eligibility check: The crew bonus is opt-in by virtue of
 * having a crew_id on the job and coming in under estimated cost. Not every
 * job will qualify, and callers shouldn't have to replicate the eligibility
 * rules. This function is pure (no DB) so it can be unit-tested cheaply.
 *
 * Eligibility rules:
 *  1. Job must be in 'completed' status.
 *  2. actual_cost must be recorded (not null) and > 0.
 *  3. actual_cost must be strictly less than estimated_cost (real savings, not rounding).
 *  4. A crew_id must be assigned (someone to pay the bonus to).
 *
 * @param {object} job - Completed job record from the jobs table.
 * @returns {{ eligible: boolean, savings: number, bonusAmount: number, reason?: string }}
 */
function calculateCrewSavings(job) {
  if (job.status !== 'completed') {
    return { eligible: false, savings: 0, bonusAmount: 0, reason: 'Job not completed' };
  }

  if (!job.crew_id) {
    return { eligible: false, savings: 0, bonusAmount: 0, reason: 'No crew assigned' };
  }

  if (job.actual_cost == null || job.actual_cost <= 0) {
    return { eligible: false, savings: 0, bonusAmount: 0, reason: 'actual_cost not recorded or zero' };
  }

  if (job.actual_cost >= job.estimated_cost) {
    return { eligible: false, savings: 0, bonusAmount: 0, reason: 'No savings (actual_cost >= estimated_cost)' };
  }

  const savings = parseFloat((job.estimated_cost - job.actual_cost).toFixed(2));
  const bonusAmount = parseFloat((savings * CREW_SAVINGS_BONUS_RATE).toFixed(2));

  return { eligible: true, savings, bonusAmount };
}

/**
 * Persist a crew savings bonus as a commission record.
 *
 * WHY reuse the commissions table: The commissions table is the single ledger
 * for all money earned by any platform user (reps, AMs, crew). Using commission_type
 * = 'crew_savings' distinguishes crew payouts from rep/AM commissions without
 * needing a separate table, and lets the OPA run unified payout reports.
 *
 * @param {object} job          - The completed job.
 * @param {object} savingsResult - Output from calculateCrewSavings (must have eligible: true).
 * @returns {Promise<object>} The inserted commission row.
 */
async function postCrewSavingsBonus(job, savingsResult) {
  if (!savingsResult.eligible) {
    throw new Error('Cannot post crew savings bonus: job is not eligible');
  }

  const { data, error } = await supabase
    .from('commissions')
    .insert({
      job_id:            job.id,
      rep_id:            job.crew_id,
      commission_type:   'crew_savings',
      rate_applied:      CREW_SAVINGS_BONUS_RATE,
      base_amount:       savingsResult.savings,         // bonus base = the savings amount, not quoted_amount
      commission_amount: savingsResult.bonusAmount,
      notes: `Savings: $${savingsResult.savings.toFixed(2)} (est: $${Number(job.estimated_cost).toFixed(2)} / actual: $${Number(job.actual_cost).toFixed(2)})`,
    })
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to post crew savings bonus: ${error.message}`);
  }

  return data;
}

module.exports = {
  calculateCrewSavings,
  postCrewSavingsBonus,
};
