/**
 * TX-03: Admin subscription management routes.
 * TX-04: Security fix — restricted to ADMIN_SUPER only (was: any ADMIN).
 *
 * A regular ADMIN of Clinic A could previously modify Clinic B's subscription.
 * This is now blocked: only ADMIN_SUPER (a platform operator role) can
 * read or modify subscriptions via these routes.
 *
 * These routes are intentionally NOT behind attachClinicContext because they
 * operate across clinics.
 *
 * NOTE: The /api/v1/admin-super/clinics/:clinicId/subscription route (TX-04)
 * is the canonical endpoint going forward. These routes are kept for backwards
 * compatibility but are now gated identically.
 *
 * Prefix registered in app.js: /api/v1/admin
 *
 * Routes:
 *   GET  /subscriptions/:clinicId   — read a clinic's subscription
 *   PATCH /subscriptions/:clinicId  — update status / plan / trial_ends_at / notes
 */

import { authenticate } from '../../../middleware/authenticate.js';
import { authorizeSuper } from '../../../middleware/authorize.js';
import { SubscriptionService } from './subscriptions.service.js';
import { UpdateSubscriptionSchema } from './subscriptions.schema.js';
import { successResponse, errorResponse } from '../../../utils/response.js';

// TX-04: Changed from authorize('*') → authorizeSuper() to close the
// cross-clinic subscription manipulation gap.
const superAuth = [authenticate, authorizeSuper()];

export async function adminSubscriptionsRoutes(fastify) {
  // ── GET /api/v1/admin/subscriptions/:clinicId ─────────────────────────────
  fastify.get('/subscriptions/:clinicId', { preHandler: superAuth }, async (request, reply) => {
    const service = new SubscriptionService(request.server.db);
    const result  = await service.getByClinicId(request.params.clinicId);
    return reply.status(200).send(successResponse(result));
  });

  // ── PATCH /api/v1/admin/subscriptions/:clinicId ───────────────────────────
  fastify.patch('/subscriptions/:clinicId', { preHandler: superAuth }, async (request, reply) => {
    const parsed = UpdateSubscriptionSchema.safeParse(request.body);

    if (!parsed.success) {
      const fields = parsed.error.issues.map((i) => ({
        field:   i.path.join('.'),
        message: i.message,
      }));
      return reply.status(422).send(errorResponse('Validation failed', { fields }));
    }

    const service = new SubscriptionService(request.server.db);
    const result  = await service.updateByClinicId(request.params.clinicId, parsed.data);

    return reply.status(200).send(successResponse(result));
  });
}
