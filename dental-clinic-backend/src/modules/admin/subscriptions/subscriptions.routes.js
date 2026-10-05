/**
 * TX-03: Admin subscription management routes.
 *
 * These routes are intentionally NOT behind attachClinicContext because they
 * operate across clinics — they are super-admin operations that must be able
 * to read/update any clinic's subscription regardless of the caller's own
 * clinic assignment.
 *
 * Access control: ADMIN role only (authorize('*') — grants full permission).
 *
 * Prefix registered in app.js: /api/v1/admin
 *
 * Routes:
 *   GET  /subscriptions/:clinicId   — read a clinic's subscription
 *   PATCH /subscriptions/:clinicId  — update status / plan / trial_ends_at / notes
 */

import { authenticate } from '../../../middleware/authenticate.js';
import { authorize } from '../../../middleware/authorize.js';
import { SubscriptionService } from './subscriptions.service.js';
import { UpdateSubscriptionSchema } from './subscriptions.schema.js';
import { successResponse, errorResponse } from '../../../utils/response.js';

const adminAuth = [authenticate, authorize('*')];

export async function adminSubscriptionsRoutes(fastify) {
  // ── GET /api/v1/admin/subscriptions/:clinicId ─────────────────────────────
  fastify.get('/subscriptions/:clinicId', { preHandler: adminAuth }, async (request, reply) => {
    const service = new SubscriptionService(request.server.db);
    const result  = await service.getByClinicId(request.params.clinicId);
    return reply.status(200).send(successResponse(result));
  });

  // ── PATCH /api/v1/admin/subscriptions/:clinicId ───────────────────────────
  fastify.patch('/subscriptions/:clinicId', { preHandler: adminAuth }, async (request, reply) => {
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
