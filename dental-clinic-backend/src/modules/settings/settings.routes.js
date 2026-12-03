import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { attachClinicContext } from '../../middleware/clinicContext.js';
import {
  getWorkingHoursHandler,
  saveWorkingHoursHandler,
  getClinicInfoHandler,
  saveClinicInfoHandler,
} from './settings.controller.js';

/**
 * Registers clinic-settings routes.
 * Prefix (set in app.js): /api/v1/settings
 *
 * GET  /working-hours  — public (patients need it for booking)
 * PUT  /working-hours  — ADMIN only
 * GET  /clinic         — authenticated staff can read clinic info
 * PUT  /clinic         — ADMIN only
 * GET  /subscription   — any authenticated clinic role (read-only, TX-04b)
 */
export async function settingsRoutes(fastify) {
  // GET: no auth required so the mobile booking screen can fetch without
  // patient-specific credentials (called before the user selects a date).
  fastify.get('/working-hours', getWorkingHoursHandler);

  // PUT: only admins may change the schedule
  fastify.put(
    '/working-hours',
    { preHandler: [authenticate, authorize('settings:*')] },
    saveWorkingHoursHandler,
  );

  fastify.get('/clinic', { preHandler: [authenticate] }, getClinicInfoHandler);

  fastify.put(
    '/clinic',
    { preHandler: [authenticate, authorize('settings:*')] },
    saveClinicInfoHandler,
  );

  // ── TX-04b: clinic-scoped subscription read (read-only) ───────────────────
  // Any authenticated clinic role may read their OWN clinic's subscription.
  // attachClinicContext enforces clinic scoping + subscription validity.
  // No authorize() — all clinic roles may read. No write route exists here.
  fastify.get(
    '/subscription',
    { preHandler: [authenticate, attachClinicContext] },
    async (request, reply) => {
      const sub = await request.server.db('subscriptions')
        .where({ clinic_id: request.clinicId })
        .first('status', 'plan', 'trial_ends_at', 'updated_at');

      return reply.status(200).send({
        success: true,
        data: sub ?? null,
        error: null,
        meta: null,
      });
    },
  );
}
