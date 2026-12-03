/**
 * Clinic Context Middleware (TX-02: Multi-Tenancy - JWT-Based)
 *
 * Attaches clinic_id to every request for data isolation.
 *
 * TX-02: Reads clinic from authenticated user's JWT (request.user.clinic_id)
 * - JWT issued at login/refresh contains user's clinic_id
 * - All database queries MUST use request.clinicId to filter data
 * - This prevents cross-clinic data leaks
 *
 * TX-03: Adds subscription enforcement.
 * After confirming the clinic exists, the middleware also loads the clinic's
 * subscription row and blocks the request (HTTP 402) when the subscription
 * is suspended, cancelled, or a trial that has expired.
 *
 * IMPORTANT — auth routes are NOT affected:
 *   /auth/login, /auth/register, and /auth/refresh have no preHandler at all,
 *   so attachClinicContext is never called for those routes. No URL-based
 *   exclusion logic is needed here.
 *
 * CRITICAL: All database queries MUST use request.clinicId in WHERE clauses.
 * This prevents cross-clinic data leaks.
 *
 * KNOWN LIMITATION: ADMIN users are currently scoped to a single clinic.
 * Multi-clinic ADMIN access is documented in TX-02_PROGRESS.md for future
 * implementation (post-TX-02 rollout).
 */

import { AppError } from '../utils/errors.js';

// ─── Subscription enforcement ────────────────────────────────────────────────

/**
 * Evaluates a subscription row and throws a 402 if the clinic should be
 * blocked. Called only from attachClinicContext.
 *
 * Rules:
 *  - No subscription row → treat as suspended (safety net for data gaps).
 *  - status = 'suspended' → 402
 *  - status = 'cancelled' → 402
 *  - status = 'trial' AND trial_ends_at is set AND trial_ends_at < NOW() → 402
 *  - status = 'trial' with NULL trial_ends_at → allowed (open-ended trial)
 *  - status = 'active' → allowed
 *
 * @param {object|null} subscription  Row from the subscriptions table, or null.
 */
function enforceSubscription(subscription) {
  if (!subscription) {
    throw new AppError(
      402,
      'No active subscription found for this clinic. Contact your administrator.',
    );
  }

  const { status, trial_ends_at } = subscription;

  if (status === 'suspended') {
    throw new AppError(
      402,
      'Your clinic subscription is suspended. Contact your administrator.',
    );
  }

  if (status === 'cancelled') {
    throw new AppError(
      402,
      'Your clinic subscription has been cancelled. Contact your administrator.',
    );
  }

  if (status === 'trial' && trial_ends_at !== null && new Date(trial_ends_at) < new Date()) {
    throw new AppError(
      402,
      'Your trial period has expired. Contact your administrator to activate a subscription.',
    );
  }

  // status = 'active', or status = 'trial' with no expiry / future expiry → allow
}

// ─── Main middleware ──────────────────────────────────────────────────────────

/**
 * Attaches clinic context to the request and enforces subscription status.
 *
 * TX-02: Reads clinic_id from JWT payload (set during authentication).
 *        Old tokens without clinic_id are rejected (force re-login).
 * TX-03: Loads the clinic's subscription row and calls enforceSubscription().
 *        Attaches request.subscription = { status, plan } for downstream use.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} reply
 */
export async function attachClinicContext(request, reply) {
  try {
    // ── Step 1: extract clinic_id from JWT ───────────────────────────────────
    const clinicId = request.user?.clinic_id;

    if (!clinicId) {
      // TX-04b: ADMIN_SUPER tokens have clinic_id = null. On routes that go
      // through authorize() they get the specific 403 message there, but on
      // routes with only [authenticate, attachClinicContext] (e.g. /patients/me)
      // this is the first place that can detect them — so we do it here too,
      // with the same actionable message instead of a misleading
      // "session outdated" error.
      if (request.user?.role === 'ADMIN_SUPER') {
        throw new AppError(
          403,
          'Admin-Super users cannot access clinic-scoped routes. Use /api/v1/admin-super/ instead.',
        );
      }
      // Genuinely outdated token (pre-TX-02) or unauthenticated request
      throw new AppError(
        401,
        'Your session is outdated. Please log in again.',
      );
    }

    // ── Step 2: confirm the clinic still exists ───────────────────────────────
    const clinic = await request.server.db('clinics')
      .where({ id: clinicId })
      .first('id', 'name');

    if (!clinic) {
      // User's clinic was deleted (should never happen due to FK RESTRICT)
      throw new AppError(
        403,
        'Your clinic assignment is invalid. Contact administrator.',
      );
    }

    // ── Step 3: load and enforce subscription (TX-03) ─────────────────────────
    const subscription = await request.server.db('subscriptions')
      .where({ clinic_id: clinicId })
      .first('status', 'plan', 'trial_ends_at');

    enforceSubscription(subscription);

    // ── Step 4: attach context to the request for downstream use ─────────────
    request.clinicId = clinicId;
    request.subscription = {
      status: subscription.status,
      plan:   subscription.plan,
    };

    // Also attach to reply locals for logging/debugging
    reply.locals = reply.locals || {};
    reply.locals.clinicId   = clinicId;
    reply.locals.clinicName = clinic.name;

    request.log.info(
      { clinicId, clinicName: clinic.name, subscriptionStatus: subscription.status },
      'Clinic context attached from JWT',
    );

  } catch (err) {
    if (err instanceof AppError) {
      throw err; // Re-throw our errors as-is
    }
    request.log.error({ err }, 'Failed to attach clinic context');
    throw new AppError(500, 'Clinic context error');
  }
}

// ─── Isolation helper ────────────────────────────────────────────────────────

/**
 * Enforces clinic isolation on queries.
 * MUST be used after attachClinicContext.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} reply
 */
export async function enforceClinicIsolation(request, reply) {
  if (!request.clinicId) {
    request.log.error('Clinic isolation enforced but no clinicId on request');
    throw new AppError(500, 'Clinic context missing');
  }
  // Clinic context is present — the repository layer MUST use request.clinicId
  // in WHERE clauses.
}

/**
 * Helper: Add clinic filter to a Knex query builder.
 * Use this in all repository queries to enforce isolation.
 *
 * @example
 * const patients = await addClinicFilter(
 *   request.server.db('patients'),
 *   request.clinicId
 * ).where({ id: patientId });
 *
 * @param {import('knex').Knex.QueryBuilder} query
 * @param {string} clinicId
 * @returns {import('knex').Knex.QueryBuilder}
 */
export function addClinicFilter(query, clinicId) {
  return query.where({ clinic_id: clinicId });
}
