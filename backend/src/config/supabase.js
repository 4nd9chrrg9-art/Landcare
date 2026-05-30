/**
 * supabase.js — Supabase service-role client initialization
 *
 * WHY service role?
 * The backend needs to perform privileged operations (e.g., reading any rep's
 * data, upserting ledgers, verifying JWTs) without being restricted by
 * Supabase Row Level Security policies. The service-role key bypasses RLS
 * entirely, which is intentional here — auth enforcement is handled in our
 * own middleware (middleware/auth.js), not by Supabase policies.
 *
 * IMPORTANT: This client must NEVER be exposed to the frontend. It is for
 * server-side use only. The SUPABASE_SERVICE_KEY env var must be kept secret.
 */

'use strict';

const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  throw new Error(
    'Missing required environment variables: SUPABASE_URL and SUPABASE_SERVICE_KEY must be set. ' +
    'Copy backend/.env.example to backend/.env and fill in your Supabase credentials.'
  );
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
  auth: {
    // Disable automatic session persistence — the backend is stateless.
    // Each request authenticates via JWT in the Authorization header.
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
});

module.exports = supabase;
