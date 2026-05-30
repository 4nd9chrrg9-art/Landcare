/**
 * commissionRates.js — Flat commission rate constants for sales reps
 *
 * WHY a dedicated constants file?
 * Rates are business rules that will change over time (negotiated each season,
 * or adjusted per rep tier). Keeping them here — rather than embedded in
 * service logic — means a rate change requires touching exactly one file,
 * with no risk of accidentally altering calculation logic.
 *
 * These are the BASE rates for rep commissions. AM rates are margin-dependent
 * and live in amRateService.js. Crew savings bonus rate is in crewSavingsService.js.
 */

'use strict';

/**
 * Flat percentage rates applied to the job's quoted_amount for rep commissions.
 * Keys match the `job_type` enum values in the jobs table.
 *
 * - maintenance: Recurring service contracts — moderate rate, high volume.
 * - renewal: Re-signing existing clients — slightly higher to incentivize retention.
 * - enhancement: Upsell add-on work (installs, landscaping) — highest rate,
 *   highest effort to close.
 */
const REP_COMMISSION_RATES = {
  maintenance: 0.08,    // 8%
  renewal: 0.10,        // 10%
  enhancement: 0.12,    // 12%
};

/**
 * AM margin-based commission rate tiers.
 * Each tier defines a minimum margin threshold and the rate applied at or above it.
 * Sorted descending so the first match wins (highest qualifying tier).
 *
 * WHY tier-based for AM but flat for reps?
 * AM performance is tied to job profitability — rewarding higher margins encourages
 * AMs to negotiate better pricing and control scope creep. Reps are incentivized on
 * revenue volume, so a flat rate on quoted_amount is simpler and more predictable.
 */
const AM_RATE_TIERS = [
  { minMargin: 0.40, rate: 0.05 },   // 40%+ margin → 5%
  { minMargin: 0.30, rate: 0.035 },  // 30–39% margin → 3.5%
  { minMargin: 0.20, rate: 0.02 },   // 20–29% margin → 2%
  { minMargin: 0,    rate: 0 },      // <20% margin → 0% (no commission)
];

/**
 * Crew savings bonus rate.
 * Applied to (estimated_cost - actual_cost) when actual < estimated on a completed job.
 * Incentivizes crews to be efficient without cutting corners on quality.
 */
const CREW_SAVINGS_BONUS_RATE = 0.10; // 10%

module.exports = {
  REP_COMMISSION_RATES,
  AM_RATE_TIERS,
  CREW_SAVINGS_BONUS_RATE,
};
