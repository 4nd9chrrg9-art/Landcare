# Landcare — Business Management Platform

A full-stack platform for managing lawn and landscape business operations: commissions, scheduling, client portal, payments, and AI-powered insights.

---

## Stack Overview

| Layer | Technology |
|-------|-----------|
| Frontend | React (PWA) — Phase 2+ |
| Backend | Node.js + Express v4 |
| Database + Auth | Supabase (PostgreSQL + JWT auth) |
| Payments | Stripe — Phase 4 |
| SMS | Twilio — Phase 3+ |
| Email | SendGrid — Phase 3+ |
| AI | Claude API — Phase 5 |

---

## Monorepo Structure

```
/frontend/          React PWA (placeholder — not built yet)
/backend/           Node.js + Express API server
/shared/            Shared types/constants (placeholder)
CLAUDE.md           This file
```

---

## User Roles

| Role | Key | Description |
|------|-----|-------------|
| Owner | `owner` | Business owner — full access to all data, financials, and settings |
| Operations Performance Analyst | `opa` | Analyzes rep/crew performance, oversees commission accuracy, runs reports |
| Account Manager | `am` | Manages client relationships; earns performance-based commission on job margin |
| Lawn Maintenance Manager | `lmm` | Oversees maintenance scheduling and crew deployment |
| Sales Rep | `rep` | Sells jobs (maintenance, renewals, enhancements); earns flat % commissions |
| Crew | `crew` | Performs fieldwork; eligible for savings bonuses when under estimated cost |

---

## Module Plan

### `services/commissionService.js`
Core commission calculation engine. Handles:
- Rep commission calculation by job type (maintenance / renewal / enhancement)
- Posting commissions to the correct ledger period
- Catch-up delta analysis (how far behind/ahead a rep is vs. milestone pace)

### `services/milestoneService.js`
Milestone tracking and period resets. Handles:
- Fetching milestone status with % achieved
- Marking milestones achieved when thresholds are hit
- Resetting quarterly and annual milestones on rollover
- Evaluating all milestones for a given rep

### `services/amRateService.js`
AM commission rate engine. Determines the AM's commission rate based on job margin %:
- Margin < 20%: 0%
- Margin 20–29%: 2%
- Margin 30–39%: 3.5%
- Margin 40%+: 5%

### `services/crewSavingsService.js`
Crew savings bonus calculator. When actual job cost comes in below estimate, the crew earns 10% of the savings as a bonus. Only applies to completed jobs with a positive actual cost.

### `routes/commissions.js`
REST API endpoints for querying and triggering commissions.

### `middleware/auth.js`
Supabase JWT verification middleware. Extracts and validates the Bearer token, attaches `req.user` to every authenticated request.

### `config/supabase.js`
Initializes the Supabase service-role client used by the backend for privileged DB operations.

---

## Database Schema Summary

### `reps`
Stores all platform users with their role. Linked to Supabase `auth.users`.

### `jobs`
Core job records. Tracks quoted amount, estimated cost, actual cost (filled on completion), and computed margin %. Linked to a rep, optional AM, and optional crew.

### `ledgers`
Aggregated earnings per rep per ledger type per period. One row per (rep, type, period_start). `total_earned` is incremented as commissions post.

### `milestones`
Quarterly and annual targets per rep per ledger type. Tracks `achieved_amount` vs `target_amount` and `is_achieved` flag. Resets on period rollover.

### `commissions`
Immutable record of every commission payout. Links to job, rep, ledger, and optionally milestone. Stores the rate applied, base amount, and final payout.

---

## How to Run Locally

### Prerequisites
- Node.js 18+
- A Supabase project (free tier works)

### Setup
```bash
cd backend
cp .env.example .env
# Fill in SUPABASE_URL, SUPABASE_SERVICE_KEY, PORT in .env
npm install
```

### Run migrations
Run each file in `src/db/migrations/` in order against your Supabase project via the Supabase SQL editor or `psql`.

### Start the server
```bash
npm run dev      # uses nodemon for hot reload
npm start        # production start
```

The API will be available at `http://localhost:<PORT>/api`.

### Health check
```
GET /health  →  { status: "ok", timestamp: "..." }
```

---

## Environment Variables

| Variable | Description |
|----------|-------------|
| `SUPABASE_URL` | Your Supabase project URL (e.g. `https://xyz.supabase.co`) |
| `SUPABASE_SERVICE_KEY` | Supabase service role secret key (never expose to frontend) |
| `PORT` | Port for the Express server (default: 3001) |

---

## Phase Roadmap

| Phase | Name | Description |
|-------|------|-------------|
| **1** | OPA Commission Engine | Rep/AM/crew commission calculation, milestones, ledgers, catch-up analysis |
| **2** | Scheduling | Job scheduling, crew assignment, calendar views, LMM dashboard |
| **3** | Client Portal | Client-facing job history, invoices, SMS/email notifications |
| **4** | Payments | Stripe integration for invoicing and payouts |
| **5** | AI Insights | Claude API integration for performance analysis, anomaly detection, recommendations |

---

## Commission Rate Constants

Flat rep commission rates by job type (defined in `src/config/commissionRates.js`):

| Job Type | Rate |
|----------|------|
| Maintenance | 8% |
| Renewal | 10% |
| Enhancement | 12% |

AM performance rates (margin-based, defined in `amRateService.js`):

| Margin % | AM Rate |
|----------|---------|
| < 20% | 0% |
| 20–29% | 2% |
| 30–39% | 3.5% |
| 40%+ | 5% |

Crew savings bonus rate: **10%** of (estimated_cost − actual_cost).
