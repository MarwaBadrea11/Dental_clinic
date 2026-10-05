/**
 * TX-04: Admin-Super panel routes.
 *
 * All routes require ADMIN_SUPER role (via authorizeSuper()).
 * These routes are intentionally NOT behind attachClinicContext — ADMIN_SUPER
 * operates across all clinics and has no clinic_id in their JWT.
 *
 * Prefix registered in app.js: /api/v1/admin-super
 *
 * Routes:
 *   GET   /clinics                          — list all clinics with subscription status
 *   PATCH /clinics/:clinicId/subscription   — update a clinic's subscription
 */

import { authenticate } from '../../middleware/authenticate.js';
import { authorizeSuper } from '../../middleware/authorize.js';
import { SubscriptionService } from '../admin/subscriptions/subscriptions.service.js';
import { UpdateSubscriptionSchema } from '../admin/subscriptions/subscriptions.schema.js';
import { successResponse, errorResponse } from '../../utils/response.js';

const superAuth = [authenticate, authorizeSuper()];

export async function adminSuperRoutes(fastify) {
  // ── GET /api/v1/admin-super/clinics ────────────────────────────────────────
  // Returns all clinics with their subscription status, plan, and trial expiry.
  // Sorted by created_at descending (newest first).
  fastify.get('/clinics', { preHandler: superAuth }, async (request, reply) => {
    const rows = await request.server.db('clinics')
      .leftJoin('subscriptions', 'clinics.id', 'subscriptions.clinic_id')
      .select(
        'clinics.id',
        'clinics.name',
        'clinics.slug',
        'clinics.created_at',
        'subscriptions.status        as subscription_status',
        'subscriptions.plan          as subscription_plan',
        'subscriptions.trial_ends_at as trial_ends_at',
        'subscriptions.notes         as subscription_notes',
      )
      .orderBy('clinics.created_at', 'desc');

    return reply.status(200).send(successResponse(rows));
  });

  // ── PATCH /api/v1/admin-super/clinics/:clinicId/subscription ───────────────
  // Update a clinic's subscription status / plan / trial_ends_at / notes.
  // Uses the same SubscriptionService and schema from TX-03.
  fastify.patch('/clinics/:clinicId/subscription', { preHandler: superAuth }, async (request, reply) => {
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
