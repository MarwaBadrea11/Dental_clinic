/**
 * TX-04b focused tests:
 *   1. GET /api/v1/settings/subscription — clinic-scoped read
 *   3. POST /api/v1/auth/register-clinic — per-IP rate limit (429)
 *   4. Routes without authorize() (e.g. GET /api/v1/patients/me) give
 *      ADMIN_SUPER a clear 403 instead of "Your session is outdated".
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../../app.js';
import bcrypt from 'bcrypt';

const PREFIX = 'tx04b';

describe('TX-04b: pre-TX-05 fixes', () => {
  let app;
  let db;
  let adminToken;
  let superToken;

  beforeAll(async () => {
    app = await buildApp();
    db  = app.db;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(async () => {
    // Cleanup
    await db('users').where('email', 'like', `${PREFIX}-%@test.local`).del();
    await db('clinics').where('slug', 'like', `${PREFIX}-%`).del();

    // Clinic + active subscription + DENTIST (a non-ADMIN clinic role)
    const [clinic] = await db('clinics')
      .insert({ name: 'TX04b Clinic', slug: `${PREFIX}-clinic` })
      .returning('*');
    await db('subscriptions').insert({
      clinic_id: clinic.id, plan: 'professional', status: 'active', trial_ends_at: null,
    });

    const pw = await bcrypt.hash('TestPass@1234', 10);
    await db('users').insert([
      {
        username: 'tx04b-dentist', email: `${PREFIX}-dentist@test.local`,
        password_hash: pw, role: 'DENTIST', clinic_id: clinic.id, is_active: true,
      },
      {
        username: 'tx04b-super', email: `${PREFIX}-super@test.local`,
        password_hash: pw, role: 'ADMIN_SUPER', clinic_id: null, is_active: true,
      },
    ]);

    for (const [email, key] of [
      [`${PREFIX}-dentist@test.local`, 'd'],
      [`${PREFIX}-super@test.local`, 's'],
    ]) {
      const res = await app.inject({
        method: 'POST', url: '/api/v1/auth/login',
        payload: { email, password: 'TestPass@1234' },
      });
      const body = JSON.parse(res.body);
      if (key === 'd') adminToken = body.data.accessToken;
      else superToken = body.data.accessToken;
    }
  });

  // ── Fix 1 ──────────────────────────────────────────────────────────────────
  describe('GET /api/v1/settings/subscription', () => {
    it('returns own clinic subscription for a non-ADMIN clinic role (DENTIST)', async () => {
      const res = await app.inject({
        method: 'GET', url: '/api/v1/settings/subscription',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(true);
      expect(body.data.status).toBe('active');
      expect(body.data.plan).toBe('professional');
      expect(body.data).toHaveProperty('trial_ends_at');
    });

    it('rejects unauthenticated requests with 401', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/settings/subscription' });
      expect(res.statusCode).toBe(401);
    });
  });

  // ── Fix 3 ──────────────────────────────────────────────────────────────────
  describe('POST /auth/register-clinic rate limit', () => {
    it('returns 429 after 5 registrations from the same IP', async () => {
      // Build a dedicated app with the production limit (5/hour/IP).
      // The shared suite app uses REGISTER_CLINIC_RATE_MAX=1000 (setup.js).
      const prev = process.env.REGISTER_CLINIC_RATE_MAX;
      process.env.REGISTER_CLINIC_RATE_MAX = '5';
      const rlApp = await buildApp();
      process.env.REGISTER_CLINIC_RATE_MAX = prev;

      let lastStatus = 0;
      let lastBody = '';

      // 6 attempts: first 5 succeed, the 6th must be 429.
      for (let i = 0; i < 6; i++) {
        const ts = Date.now() + i;
        const res = await rlApp.inject({
          method: 'POST', url: '/api/v1/auth/register-clinic',
          payload: {
            clinic_name:    `${PREFIX} RateLimit ${ts}`,
            admin_name:     'Rate Admin',
            admin_email:    `${PREFIX}-rate-${ts}@test.local`,
            admin_password: 'TestPass@1234',
          },
        });
        lastStatus = res.statusCode;
        lastBody   = res.body;
        // Remove successful registrations so the next iteration starts clean
        if (res.statusCode === 201) {
          const clinicId = JSON.parse(res.body).data.clinic.id;
          await db('users').where('clinic_id', clinicId).del();
          await db('clinics').where('id', clinicId).del();
        }
      }

      expect(lastStatus).toBe(429);
      expect(lastBody).toMatch(/Too many/i);

        // NOTE: rlApp is intentionally NOT closed here. The knex plugin uses a
        // module-level singleton pool shared by all app instances, so closing
        // rlApp would destroy the shared connection pool for the remaining
        // tests. The main app's afterAll close destroys the pool once.
      });
  });

  // ── Fix 4 ──────────────────────────────────────────────────────────────────
  describe('Routes without authorize() — ADMIN_SUPER clear 403', () => {
    it('GET /api/v1/patients/me returns 403 with admin-super message for ADMIN_SUPER', async () => {
      const res = await app.inject({
        method: 'GET', url: '/api/v1/patients/me',
        headers: { Authorization: `Bearer ${superToken}` },
      });
      expect(res.statusCode).toBe(403);
      const body = JSON.parse(res.body);
      expect(body.error).toMatch(/admin-super/i);
    });
  });
});
