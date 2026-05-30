'use strict';

const supabase = require('../config/supabase');
const { AM_RATE_TIERS } = require('../config/commissionRates');

/**
 * Determine the AM commission rate based on job margin percentage.
 *
 * WHY tiered rates for AMs: AMs negotiate pricing, scope, and materials with
 * clients. A tiered structure rewards them for protecting margin, not just
 * closing deals. At sub-20% margin the job is barely profitable, so no
 * commission is paid — this prevents AMs from discounting heavily just to close.
 *
 * @param {number} marginPercent - As a decimal fraction (e.g., 0.35 for 35%).
 * @returns {number} Commission rate as a decimal (e.g., 0.035 for 3.5%).
 */
function getAMRate(marginPercent) {
  if (typeof marginPercent !== 'number' || isNaN(marginPercent)) {
    throw new Error('marginPercent must be a number');
  }

  // Tiers are sorted descending — first match wins the highest applicable rate.
  for (const tier of AM_RATE_TIERS) {
    if (marginPercent >= tier.minMargin) {
      return tier.rate;
    }
  }

  // This shouldn't be reached because AM_RATE_TIERS includes a 0% floor tier,
  // but guards against a misconfigured rates array.
  return 0;
}

/**
 * Compute the margin percentage from job financials.
 *
 * WHY compute rather than trust the stored margin_percent: The stored value on
 * the job row is set at completion time by the application, but we recompute
 * here to ensure commission calculations are always based on consistent math,
 * not a potentially stale or manually-edited column value.
 *
 * @param {number} quotedAmount - The price charged to the client.
 * @param {number} actualCost   - The true cost to deliver the job.
 * @returns {number} Margin as a decimal fraction (can be negative for loss jobs).
 */
function computeMarginPercent(quotedAmount, actualCost) {
  if (quotedAmount <= 0) {
    throw new Error('quotedAmount must be greater than 0 to compute margin');
  }
  return (quotedAmount - actualCost) / quotedAmount;
}

/**
 * Calculate the AM's commission for a given completed job.
 *
 * Returns null if no AM is assigned to the job (am_id is null) or if the
 * computed margin falls below the minimum tier (0% rate).
 *
 * @param {object} job - Completed job record from the jobs table.
 * @param {string|null} job.am_id
 * @param {number} job.quoted_amount
 * @param {number} job.actual_cost
 * @returns {{ amId: string, jobId: string, commissionType: string, rate: number,
 *             marginPercent: number, baseAmount: number, commissionAmount: number }|null}
 */
function calculateAMCommission(job) {
  if (!job.am_id) {
    return null; // No AM assigned; no commission to calculate.
  }

  if (job.actual_cost == null) {
    throw new Error(`Job ${job.id} has no actual_cost — cannot compute AM commission`);
  }

  const marginPercent = computeMarginPercent(job.quoted_amount, job.actual_cost);
  const rate = getAMRate(marginPercent);

  if (rate === 0) {
    return null; // Below minimum margin threshold — AM earns nothing on this job.
  }

  return {
    amId:             job.am_id,
    jobId:            job.id,
    commissionType:   'am_performance',
    rate,
    marginPercent:    parseFloat(marginPercent.toFixed(4)),
    baseAmount:       job.quoted_amount,
    commissionAmount: parseFloat((job.quoted_amount * rate).toFixed(2)),
  };
}

/**
 * Persist the AM commission record to the commissions table.
 *
 * WHY no ledger for AM commissions: AM performance commissions are not tracked
 * against a milestone ledger (Phase 1). They're recorded as standalone commission
 * rows linked only to the job. Ledger integration for AMs is deferred to Phase 2.
 *
 * @param {object} commissionData - Output from calculateAMCommission.
 * @returns {Promise<object>} The inserted commission row.
 */
async function postAMCommission(commissionData) {
  const { data, error } = await supabase
    .from('commissions')
    .insert({
      job_id:            commissionData.jobId,
      rep_id:            commissionData.amId,
      commission_type:   commissionData.commissionType,
      rate_applied:      commissionData.rate,
      base_amount:       commissionData.baseAmount,
      commission_amount: commissionData.commissionAmount,
      notes: `Margin: ${(commissionData.marginPercent * 100).toFixed(1)}%`,
    })
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to insert AM commission: ${error.message}`);
  }

  return data;
}

module.exports = {
  getAMRate,
  computeMarginPercent,
  calculateAMCommission,
  postAMCommission,
};
