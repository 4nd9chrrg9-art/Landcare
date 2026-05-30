'use strict';

const express = require('express');
const supabase = require('../config/supabase');
const { requireAuth, requireRole } = require('../middleware/auth');
const commissionService = require('../services/commissionService');
const milestoneService = require('../services/milestoneService');
const amRateService = require('../services/amRateService');
const crewSavingsService = require('../services/crewSavingsService');

const router = express.Router();

// All commission routes require authentication.
router.use(requireAuth);

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/commissions/:repId
// Returns all commission records for a rep, with optional filters.
//
// Query params:
//   ledgerType  - filter by commission_type prefix ('maintenance','renewal','enhancement')
//   year        - filter by commission created_at year (string)
//   quarter     - 1–4, filter by calendar quarter of created_at
// ─────────────────────────────────────────────────────────────────────────────
router.get('/:repId', requireRole(['owner', 'opa', 'rep', 'am']), async (req, res, next) => {
  try {
    const { repId } = req.params;
    const { ledgerType, year, quarter } = req.query;

    // Reps can only view their own commissions; OPA and owner can view anyone's.
    if (req.user.rep.role === 'rep' && req.user.rep.id !== repId) {
      return res.status(403).json({ error: 'Reps can only view their own commissions' });
    }

    let query = supabase
      .from('commissions')
      .select('*, jobs(job_type, job_date, quoted_amount, actual_cost, status)')
      .eq('rep_id', repId)
      .order('created_at', { ascending: false });

    if (ledgerType) {
      // commission_type values follow the pattern: rep_maintenance, rep_renewal, etc.
      query = query.like('commission_type', `%${ledgerType}%`);
    }

    if (year) {
      // Filter by year using gte/lte on created_at.
      query = query
        .gte('created_at', `${year}-01-01T00:00:00Z`)
        .lte('created_at', `${year}-12-31T23:59:59Z`);
    }

    const { data, error } = await query;
    if (error) throw error;

    // Apply quarter filter in-memory (Supabase doesn't have a native quarter extractor).
    let result = data;
    if (quarter && year) {
      const q = parseInt(quarter, 10);
      const quarterMonths = { 1: [1,2,3], 2: [4,5,6], 3: [7,8,9], 4: [10,11,12] };
      const months = quarterMonths[q] || [];
      result = data.filter(c => {
        const month = new Date(c.created_at).getMonth() + 1;
        return months.includes(month);
      });
    }

    res.json({ repId, count: result.length, commissions: result });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/commissions/:repId/ledger
// Returns the ledger summary for a rep across all three job types.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/:repId/ledger', requireRole(['owner', 'opa', 'rep']), async (req, res, next) => {
  try {
    const { repId } = req.params;

    if (req.user.rep.role === 'rep' && req.user.rep.id !== repId) {
      return res.status(403).json({ error: 'Reps can only view their own ledger' });
    }

    const { data, error } = await supabase
      .from('ledgers')
      .select('*')
      .eq('rep_id', repId)
      .order('period_start', { ascending: false });

    if (error) throw error;

    res.json({ repId, ledgers: data });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/commissions/:repId/milestones
// Returns all milestones for a rep with percentage achieved.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/:repId/milestones', requireRole(['owner', 'opa', 'rep']), async (req, res, next) => {
  try {
    const { repId } = req.params;

    if (req.user.rep.role === 'rep' && req.user.rep.id !== repId) {
      return res.status(403).json({ error: 'Reps can only view their own milestones' });
    }

    const { data, error } = await supabase
      .from('milestones')
      .select('*')
      .eq('rep_id', repId)
      .order('year', { ascending: false })
      .order('quarter', { ascending: false, nullsFirst: false });

    if (error) throw error;

    // Attach percentAchieved to each milestone.
    const enriched = data.map(m => ({
      ...m,
      percentAchieved: m.target_amount > 0
        ? parseFloat(((m.achieved_amount / m.target_amount) * 100).toFixed(1))
        : 0,
    }));

    res.json({ repId, milestones: enriched });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/commissions/:repId/catchup
// Returns catch-up delta analysis for each active milestone ledger type.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/:repId/catchup', requireRole(['owner', 'opa', 'rep']), async (req, res, next) => {
  try {
    const { repId } = req.params;

    if (req.user.rep.role === 'rep' && req.user.rep.id !== repId) {
      return res.status(403).json({ error: 'Reps can only view their own catch-up data' });
    }

    const now = new Date();
    const year = now.getFullYear();
    const quarter = Math.ceil((now.getMonth() + 1) / 3);

    const quarterEnds = [null, `${year}-03-31`, `${year}-06-30`, `${year}-09-30`, `${year}-12-31`];
    const periodEnd = quarterEnds[quarter];

    // Fetch all quarterly milestones for this rep in the current quarter.
    const { data: milestones, error } = await supabase
      .from('milestones')
      .select('*')
      .eq('rep_id', repId)
      .eq('period_type', 'quarterly')
      .eq('year', year)
      .eq('quarter', quarter);

    if (error) throw error;

    // getCatchUpDelta fetches the ledger and milestone from DB itself — run in parallel.
    const deltas = await Promise.all(
      milestones.map(m =>
        commissionService.getCatchUpDelta(repId, m.ledger_type, now.toISOString().slice(0, 10))
      )
    );

    res.json({ repId, year, quarter, asOf: now.toISOString().slice(0, 10), catchUp: deltas });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/commissions/calculate
// Trigger full commission calculation for a completed job.
// Body: { jobId: string }
//
// This is the primary write endpoint. Called when a job's status is set to
// 'completed'. It orchestrates rep, AM, and crew commission calculation in one
// atomic sequence.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/calculate', requireRole(['owner', 'opa', 'lmm']), async (req, res, next) => {
  try {
    const { jobId } = req.body;

    if (!jobId) {
      return res.status(400).json({ error: 'jobId is required' });
    }

    const { data: job, error: jobError } = await supabase
      .from('jobs')
      .select('*')
      .eq('id', jobId)
      .single();

    if (jobError || !job) {
      return res.status(404).json({ error: `Job ${jobId} not found` });
    }

    if (job.status !== 'completed') {
      return res.status(422).json({
        error: `Job must be in 'completed' status to calculate commissions (current: ${job.status})`,
      });
    }

    const results = { jobId, repCommission: null, amCommission: null, crewSavings: null };

    // 1. Rep commission — always calculated for completed jobs.
    const repCommissionData = await commissionService.calculateRepCommission(job);
    results.repCommission = await commissionService.postCommissionToLedger(
      repCommissionData,
      job.job_type,
      job.rep_id
    );

    // 2. AM commission — only if an AM is assigned and margin qualifies.
    const amCalc = amRateService.calculateAMCommission(job);
    if (amCalc) {
      results.amCommission = await amRateService.postAMCommission(amCalc);
    }

    // 3. Crew savings bonus — only if crew is assigned and came in under estimate.
    const crewCalc = crewSavingsService.calculateCrewSavings(job);
    if (crewCalc.eligible) {
      results.crewSavings = await crewSavingsService.postCrewSavingsBonus(job, crewCalc);
    }

    // 4. Evaluate all milestones for this rep after posting (may mark one as achieved).
    const newlyAchieved = await milestoneService.evaluateAllMilestones(job.rep_id);
    results.newlyAchievedMilestones = newlyAchieved;

    res.status(201).json(results);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
