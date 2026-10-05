import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import {
  registerHandler,
  loginHandler,
  refreshHandler,
  logoutHandler,
  getMeHandler,
  updateMeHandler,
  uploadAvatarHandler,
  removeAvatarHandler,
  changePasswordHandler,
} from './auth.controller.js';
import { RegisterClinicSchema } from './register-clinic.schema.js';
import { RegisterClinicService } from './register-clinic.service.js';
import { successResponse, errorResponse } from '../../utils/response.js';

export async function authRoutes(fastify) {
  fastify.post('/register', registerHandler);
  fastify.post('/login', loginHandler);
  fastify.post('/refresh', refreshHandler);
  fastify.post('/logout', { preHandler: [authenticate] }, logoutHandler);

  // ── TX-04: Public clinic self-registration ─────────────────────────────────
  // No preHandler — fully public. Creates clinic + trial subscription + ADMIN
  // user in a single transaction. The caller logs in separately via /login.
  fastify.post('/register-clinic', async (request, reply) => {
    const parsed = RegisterClinicSchema.safeParse(request.body);
    if (!parsed.success) {
      const fields = parsed.error.issues.map((i) => ({
        field:   i.path.join('.'),
        message: i.message,
      }));
      return reply.status(422).send(errorResponse('Validation failed', { fields }));
    }

    const service = new RegisterClinicService(request.server.db);
    const { clinic, subscription, user } = await service.register(parsed.data);

    return reply.status(201).send(successResponse({
      clinic: {
        id:   clinic.id,
        name: clinic.name,
        slug: clinic.slug,
      },
      subscription: {
        status:        subscription.status,
        plan:          subscription.plan,
        trial_ends_at: subscription.trial_ends_at,
      },
      admin: {
        id:       user.id,
        username: user.username,
        email:    user.email,
        role:     user.role,
      },
    }));
  });

  fastify.get('/me', { preHandler: [authenticate] }, getMeHandler);
  fastify.patch('/me', { preHandler: [authenticate] }, updateMeHandler);
  fastify.post('/me/avatar', { preHandler: [authenticate] }, uploadAvatarHandler);
  fastify.delete('/me/avatar', { preHandler: [authenticate] }, removeAvatarHandler);
  fastify.post('/change-password', { preHandler: [authenticate] }, changePasswordHandler);

  /**
   * GET /api/v1/auth/users?role=DENTIST
   * Returns active users, optionally filtered by role.
   * Used by the appointment form to populate the doctor dropdown.
   */
  fastify.get('/users', { preHandler: [authenticate, authorize('appointments:read')] }, async (request, reply) => {
    const { role } = request.query;
    const q = request.server.db('users')
      .select('id', 'username', 'email', 'role')
      .where({ is_active: true })
      .orderBy('username', 'asc');

    if (role) q.where({ role: role.toUpperCase() });

    const users = await q;
    return reply.status(200).send(successResponse(users));
  });

  /**
   * GET /api/v1/auth/dentists
   * Patient-accessible endpoint — returns only active DENTIST users.
   * Requires authentication only (no extra permission needed).
   * Used by the mobile patient app booking screen.
   */
  fastify.get('/dentists', { preHandler: [authenticate] }, async (request, reply) => {
    const dentists = await request.server.db('users')
      .select('id', 'username', 'email', 'role')
      .where({ is_active: true, role: 'DENTIST' })
      .orderBy('username', 'asc');
    return reply.status(200).send(successResponse(dentists));
  });
}
