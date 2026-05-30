'use strict';

const supabase = require('../config/supabase');

/**
 * Supabase JWT auth middleware.
 *
 * WHY: We verify JWTs server-side rather than relying on Supabase RLS because
 * the backend uses the service-role client (which bypasses RLS). This middleware
 * is the only auth gate — it must run on every protected route. It also resolves
 * the rep record so downstream handlers have a fully typed user, not just a raw
 * Supabase auth object.
 *
 * Flow:
 *   1. Extract Bearer token from Authorization header.
 *   2. Verify with Supabase (validates signature + expiry).
 *   3. Look up the matching rep row (role, id) from the reps table.
 *   4. Attach { authUser, rep } to req.user.
 *
 * If any step fails, respond 401 immediately — do not call next().
 */
async function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';

  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or malformed Authorization header' });
  }

  const token = authHeader.slice(7); // strip "Bearer "

  // Verify the JWT against the Supabase project's signing key.
  const { data: { user: authUser }, error: authError } = await supabase.auth.getUser(token);

  if (authError || !authUser) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  // Resolve the rep record. If no rep row exists the user hasn't been provisioned
  // in the platform yet (possible during onboarding), so we reject with 403.
  const { data: rep, error: repError } = await supabase
    .from('reps')
    .select('id, name, role')
    .eq('user_id', authUser.id)
    .single();

  if (repError || !rep) {
    return res.status(403).json({ error: 'User has no associated rep profile' });
  }

  req.user = { authUser, rep };
  next();
}

/**
 * Role guard factory. Returns middleware that rejects requests from reps whose
 * role is not in the allowedRoles array.
 *
 * WHY a factory: routes declare their access requirements inline (e.g.,
 * `requireRole(['owner', 'opa'])`) making permissions visible without
 * hunting through a separate ACL config.
 *
 * Must be used AFTER requireAuth in the middleware chain.
 *
 * @param {string[]} allowedRoles - Roles permitted to access the route.
 */
function requireRole(allowedRoles) {
  return (req, res, next) => {
    if (!req.user?.rep) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    if (!allowedRoles.includes(req.user.rep.role)) {
      return res.status(403).json({
        error: `Access denied. Required roles: ${allowedRoles.join(', ')}`,
      });
    }
    next();
  };
}

module.exports = { requireAuth, requireRole };
