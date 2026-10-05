/**
 * TX-04: Self-service clinic registration + Admin-Super panel tests.
 *
 * Scenarios covered:
 *  1.  POST /auth/register-clinic — successful end-to-end registration:
 *        clinic row created, subscription row created (status='trial',
 *        trial_ends_at set ~14 days out), ADMIN user created, 201 returned.
 *  2.  POST /auth/register-clinic — slug auto-derived from clinic_name
 *        when clinic_slug is omitted.
 *  3.  POST /auth/register-clinic — caller-supplied clinic_slug is used as-is.
 *  4.  POST /auth/register-clinic — duplicate email → 409 with clear message.
 *  5.  POST /auth/register-clinic — duplicate slug (same clinic_name, second
 *        attempt) → 409 with clear message.
 *  6.  POST /auth/register-clinic — missing required fields → 422.
 *  7.  New clinic gets trial status automatically (the TX-03 note, now testable):
 *        register → confirm subscription.status = 'trial' in DB.
 *  8.  Register → login → access clinic-scoped data (end-to-end):
 *        the new ADMIN can log in and call GET /api/v1/patients.
 *  9.  ADMIN_SUPER login — no clinic_id, login succeeds, JWT issued.
 * 10.  ADMIN_SUPER can list all clinics via GET /api/v1/admin-super/clinics.
 * 11.  ADMIN_SUPER can modify a clinic's subscription via
 *        PATCH /api/v1/admin-super/clinics/:clinicId/subscription.
 * 12.  Regular ADMIN cannot reach GET /api/v1/admin/subscriptions/:clinicId
 *        (TX-03 endpoint now restricted → 403).
 * 13.  Regular ADMIN cannot reach PATCH /api/v1/admin-super/clinics/:id/subscription
 *        (admin-super route → 403).
 * 14.  ADMIN_SUPER hitting a clinic-scoped route (GET /api/v1/patients) gets 403
 *        with the "use /admin-super/ instead" message.
 *
 * Setup approach (matches existing isolation test pattern):
 *  - Unique slug/email prefixes prevent interference with other test files.
 *  - ADMIN_SUPER user created by direct DB insert (no HTTP endpoint exists for
 *    creating super-admin accounts — intentional by design).
 *  - beforeEach cleans up only this file's data.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../../app.js';
import bcrypt from 'bcrypt';

const PREFIX   = 'tx04-reg';
const SUB_URL  = (id) => `/api/v1/admin/subscriptions/${id}`;
const SUPER_SUB_URL = (id) => `/api/v1/admin-super/clinics/${id}/subscription`;
const SUPER_LIST_URL = '/api/v1/admin-super/clinics';
const REGISTER_URL   = '/api/v1/auth/register-clinic';
const LOGIN_URL      = '/api/v1/auth/login';
const PATIENTS_URL   = '/api/v1/patients';

// ── Shared helpers ────────────────────────────────────────────────────────────

/** Registers a clinic via the HTTP endpoint and returns the parsed body. */
async function registerClinic(app, overrides = {}) {
  const ts = Date.now();
  const payload = {
    clinic_name:    `${PREFIX} Dental ${ts}`,
    admin_name:     `${PREFIX} Admin ${ts}`,
    admin_email:    `${PREFIX}-admin-${ts}@test.local`,
    admin_password: 'TestPass@1234',
    ...overrides,
  };
  const res = await app.inject({ method: 'POST', url: REGISTER_URL, payload });
  return { res, payload };
}

/** Logs in via the HTTP endpoint and returns the access token. */
async function login(app, email, password = 'TestPass@1234') {
  const res  = await app.inject({ method: 'POST', url: LOGIN_URL, payload: { email, password } });
  const body = JSON.parse(res.body);
  return { res, token: body.data?.accessToken ?? null };
}

// ─────────────────────────────────────────────────────────────────────────────

describe('TX-04: Clinic self-registration + Admin-Super panel', () => {
  let app;
  let db;

  // ADMIN_SUPER test user — created in beforeEach, reused across tests.
  let superAdminToken;
  let superAdminEmail;

  beforeAll(async () => {
    app = await buildApp();
    db  = app.db;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(async () => {
    // ── Cleanup (FK-safe order) ──────────────────────────────────────────────
    // subscriptions cascade-deletes when clinic is deleted.
    // users.clinic_id FK is RESTRICT — delete users first.
    await db('users').where('email', 'like', `${PREFIX}-%@test.local`).del();
    await db('clinics').where('slug', 'like', `${PREFIX}-%`).del();
    // ADMIN_SUPER user has no clinic_id — delete by email pattern separately
    await db('users').where('email', 'like', `${PREFIX}-super-%@test.local`).del();

    // ── Create a platform ADMIN_SUPER user for panel tests ───────────────────
    // There is no HTTP endpoint for this — operators create super-admins directly.
    superAdminEmail = `${PREFIX}-super-${Date.now()}@test.local`;
    const pw = await bcrypt.hash('SuperPass@1234', 10);
    await db('users').insert({
      username:      `${PREFIX}-super`,
      email:         superAdminEmail,
      password_hash: pw,
      role:          'ADMIN_SUPER',
      clinic_id:     null,   // ADMIN_SUPER has no clinic
      is_active:     true,
    });

    const { token } = await login(app, superAdminEmail, 'SuperPass@1234');
    superAdminToken = token;
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. Successful end-to-end registration
  // ═══════════════════════════════════════════════════════════════════════════
  describe('POST /auth/register-clinic — success', () => {
    it('creates clinic, trial subscription, and ADMIN user — returns 201', async () => {
      const { res, payload } = await registerClinic(app);

      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(true);

      // Response shape
      expect(body.data.clinic.name).toBe(payload.clinic_name);
      expect(body.data.admin.email).toBe(payload.admin_email);
      expect(body.data.admin.role).toBe('ADMIN');
      expect(body.data.subscription.status).toBe('trial');
      expect(body.data.subscription.plan).toBe('trial');
      expect(body.data.subscription.trial_ends_at).not.toBeNull();

      // Verify all three rows exist in the DB
      const clinicRow = await db('clinics').where({ id: body.data.clinic.id }).first();
      expect(clinicRow).toBeDefined();
      expect(clinicRow.name).toBe(payload.clinic_name);

      const subRow = await db('subscriptions').where({ clinic_id: body.data.clinic.id }).first();
      expect(subRow).toBeDefined();
      expect(subRow.status).toBe('trial');

      const userRow = await db('users').where({ id: body.data.admin.id }).first();
      expect(userRow).toBeDefined();
      expect(userRow.role).toBe('ADMIN');
      expect(userRow.clinic_id).toBe(body.data.clinic.id);
    });

    // 2. Slug auto-derived
    it('auto-derives slug from clinic_name when clinic_slug is omitted', async () => {
      const ts = Date.now();
      const res = await app.inject({
        method:  'POST',
        url:     REGISTER_URL,
        payload: {
          clinic_name:    `${PREFIX} Auto Slug ${ts}`,
          admin_name:     'Auto Admin',
          admin_email:    `${PREFIX}-autoslug-${ts}@test.local`,
          admin_password: 'TestPass@1234',
          // no clinic_slug
        },
      });

      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body);
      // slugify("tx04-reg Auto Slug <ts>") → "tx04-reg-auto-slug-<ts>"
      expect(body.data.clinic.slug).toMatch(/^tx04-reg-auto-slug-\d+$/);
    });

    // 3. Caller-supplied slug used as-is
    it('uses caller-supplied clinic_slug when provided', async () => {
      const ts   = Date.now();
      const slug = `${PREFIX}-custom-${ts}`;
      const res  = await app.inject({
        method:  'POST',
        url:     REGISTER_URL,
        payload: {
          clinic_name:    `${PREFIX} Custom Slug Clinic ${ts}`,
          clinic_slug:    slug,
          admin_name:     'Custom Admin',
          admin_email:    `${PREFIX}-customslug-${ts}@test.local`,
          admin_password: 'TestPass@1234',
        },
      });

      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body);
      expect(body.data.clinic.slug).toBe(slug);
    });

    // 7. New clinic gets trial status automatically (TX-03 note, now testable)
    it('new clinic subscription status is "trial" with trial_ends_at ~14 days out', async () => {
      const { res } = await registerClinic(app);
      const body    = JSON.parse(res.body);

      const subRow = await db('subscriptions')
        .where({ clinic_id: body.data.clinic.id })
        .first();

      expect(subRow.status).toBe('trial');
      expect(subRow.plan).toBe('trial');

      const trialEnd = new Date(subRow.trial_ends_at);
      const now      = new Date();
      const diffDays = (trialEnd - now) / (1000 * 60 * 60 * 24);
      // Should be between 13 and 15 days from now
      expect(diffDays).toBeGreaterThan(13);
      expect(diffDays).toBeLessThan(15);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 4 & 5. Duplicate rejection
  // ═══════════════════════════════════════════════════════════════════════════
  describe('POST /auth/register-clinic — conflict errors', () => {
    it('rejects duplicate admin_email with 409 and clear message', async () => {
      const { payload } = await registerClinic(app);

      // Second attempt with the same email, different clinic name
      const ts2 = Date.now() + 1;
      const res2 = await app.inject({
        method:  'POST',
        url:     REGISTER_URL,
        payload: {
          clinic_name:    `${PREFIX} Second Clinic ${ts2}`,
          admin_name:     'Another Admin',
          admin_email:    payload.admin_email,  // same email
          admin_password: 'TestPass@1234',
        },
      });

      expect(res2.statusCode).toBe(409);
      const body = JSON.parse(res2.body);
      expect(body.success).toBe(false);
      expect(body.error).toMatch(/already registered/i);
    });

    it('rejects duplicate clinic_slug with 409 and clear message', async () => {
      const ts   = Date.now();
      const slug = `${PREFIX}-dup-slug-${ts}`;

      // First registration
      await app.inject({
        method:  'POST',
        url:     REGISTER_URL,
        payload: {
          clinic_name:    `${PREFIX} Dup Slug A ${ts}`,
          clinic_slug:    slug,
          admin_name:     'Admin A',
          admin_email:    `${PREFIX}-dup-a-${ts}@test.local`,
          admin_password: 'TestPass@1234',
        },
      });

      // Second registration with the same slug
      const res2 = await app.inject({
        method:  'POST',
        url:     REGISTER_URL,
        payload: {
          clinic_name:    `${PREFIX} Dup Slug B ${ts}`,
          clinic_slug:    slug,
          admin_name:     'Admin B',
          admin_email:    `${PREFIX}-dup-b-${ts}@test.local`,
          admin_password: 'TestPass@1234',
        },
      });

      expect(res2.statusCode).toBe(409);
      const body = JSON.parse(res2.body);
      expect(body.success).toBe(false);
      expect(body.error).toMatch(/already exists/i);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 6. Validation errors
  // ═══════════════════════════════════════════════════════════════════════════
  describe('POST /auth/register-clinic — validation', () => {
    it('returns 422 when required fields are missing', async () => {
      const res = await app.inject({
        method:  'POST',
        url:     REGISTER_URL,
        payload: {},
      });
      expect(res.statusCode).toBe(422);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(false);
    });

    it('returns 422 when admin_password does not meet complexity requirements', async () => {
      const ts  = Date.now();
      const res = await app.inject({
        method:  'POST',
        url:     REGISTER_URL,
        payload: {
          clinic_name:    `${PREFIX} Weak Pass ${ts}`,
          admin_name:     'Admin',
          admin_email:    `${PREFIX}-weakpass-${ts}@test.local`,
          admin_password: 'weakpassword',  // no uppercase, no digit, no special char
        },
      });
      expect(res.statusCode).toBe(422);
    });

    it('returns 422 for an invalid clinic_slug (contains uppercase)', async () => {
      const ts  = Date.now();
      const res = await app.inject({
        method:  'POST',
        url:     REGISTER_URL,
        payload: {
          clinic_name:    `${PREFIX} Bad Slug ${ts}`,
          clinic_slug:    'Invalid-Slug-WITH-UPPER',
          admin_name:     'Admin',
          admin_email:    `${PREFIX}-badslug-${ts}@test.local`,
          admin_password: 'TestPass@1234',
        },
      });
      expect(res.statusCode).toBe(422);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 8. Register → login → access own clinic data (end-to-end)
  // ═══════════════════════════════════════════════════════════════════════════
  describe('End-to-end: register → login → access clinic data', () => {
    it('new ADMIN can log in and reach GET /api/v1/patients after registration', async () => {
      const { payload } = await registerClinic(app);

      // Login with the newly registered admin
      const { res: loginRes, token } = await login(app, payload.admin_email);
      expect(loginRes.statusCode).toBe(200);
      expect(token).not.toBeNull();

      // Access a clinic-scoped route — should pass subscription + clinic context
      const patientsRes = await app.inject({
        method:  'GET',
        url:     PATIENTS_URL,
        headers: { Authorization: `Bearer ${token}` },
      });

      // 200 = passed authentication, clinic context, AND subscription check
      expect(patientsRes.statusCode).toBe(200);
      const body = JSON.parse(patientsRes.body);
      expect(body.success).toBe(true);
      expect(Array.isArray(body.data)).toBe(true);
      // New clinic has no patients yet
      expect(body.data).toHaveLength(0);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 9. ADMIN_SUPER login — no clinic_id
  // ═══════════════════════════════════════════════════════════════════════════
  describe('ADMIN_SUPER login', () => {
    it('ADMIN_SUPER with null clinic_id can log in and receives a JWT', async () => {
      const { res, token } = await login(app, superAdminEmail, 'SuperPass@1234');
      expect(res.statusCode).toBe(200);
      expect(token).not.toBeNull();

      const body = JSON.parse(res.body);
      expect(body.data.user.role).toBe('ADMIN_SUPER');
      // clinic_id is null in the JWT — confirm no 500 error
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 10. ADMIN_SUPER lists all clinics
  // ═══════════════════════════════════════════════════════════════════════════
  describe('GET /api/v1/admin-super/clinics', () => {
    it('ADMIN_SUPER can list all clinics with their subscription status', async () => {
      // Register two clinics to ensure there's data
      const ts = Date.now();
      await app.inject({
        method:  'POST',
        url:     REGISTER_URL,
        payload: {
          clinic_name:    `${PREFIX} List A ${ts}`,
          admin_name:     'List Admin A',
          admin_email:    `${PREFIX}-list-a-${ts}@test.local`,
          admin_password: 'TestPass@1234',
        },
      });
      await app.inject({
        method:  'POST',
        url:     REGISTER_URL,
        payload: {
          clinic_name:    `${PREFIX} List B ${ts + 1}`,
          admin_name:     'List Admin B',
          admin_email:    `${PREFIX}-list-b-${ts + 1}@test.local`,
          admin_password: 'TestPass@1234',
        },
      });

      const res  = await app.inject({
        method:  'GET',
        url:     SUPER_LIST_URL,
        headers: { Authorization: `Bearer ${superAdminToken}` },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(true);
      expect(Array.isArray(body.data)).toBe(true);

      // Both newly registered clinics appear in the list
      const slugs = body.data.map((r) => r.slug);
      expect(slugs.some((s) => s.includes(`${PREFIX}-list-a-`))).toBe(true);
      expect(slugs.some((s) => s.includes(`${PREFIX}-list-b-`))).toBe(true);

      // Each row has the expected subscription fields
      const firstRow = body.data[0];
      expect(firstRow).toHaveProperty('subscription_status');
      expect(firstRow).toHaveProperty('subscription_plan');
      expect(firstRow).toHaveProperty('trial_ends_at');
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 11. ADMIN_SUPER modifies a clinic's subscription
  // ═══════════════════════════════════════════════════════════════════════════
  describe('PATCH /api/v1/admin-super/clinics/:clinicId/subscription', () => {
    it('ADMIN_SUPER can suspend a clinic, which immediately blocks its ADMIN', async () => {
      // Register a clinic
      const { res: regRes, payload } = await registerClinic(app);
      const clinicId = JSON.parse(regRes.body).data.clinic.id;

      // Get an admin token for that clinic
      const { token: adminToken } = await login(app, payload.admin_email);

      // Confirm access works before suspension
      const beforeRes = await app.inject({
        method:  'GET',
        url:     PATIENTS_URL,
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(beforeRes.statusCode).toBe(200);

      // ADMIN_SUPER suspends the clinic
      const patchRes = await app.inject({
        method:  'PATCH',
        url:     SUPER_SUB_URL(clinicId),
        headers: { Authorization: `Bearer ${superAdminToken}` },
        payload: { status: 'suspended', notes: 'Suspended by test' },
      });
      expect(patchRes.statusCode).toBe(200);
      const patchBody = JSON.parse(patchRes.body);
      expect(patchBody.data.subscription.status).toBe('suspended');

      // Clinic ADMIN's next request is now blocked with 402
      const afterRes = await app.inject({
        method:  'GET',
        url:     PATIENTS_URL,
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(afterRes.statusCode).toBe(402);
      expect(JSON.parse(afterRes.body).error).toMatch(/suspended/i);

      // ADMIN_SUPER re-activates the clinic
      const reactivateRes = await app.inject({
        method:  'PATCH',
        url:     SUPER_SUB_URL(clinicId),
        headers: { Authorization: `Bearer ${superAdminToken}` },
        payload: { status: 'active' },
      });
      expect(reactivateRes.statusCode).toBe(200);
      expect(JSON.parse(reactivateRes.body).data.subscription.status).toBe('active');

      // Access is restored
      const restoredRes = await app.inject({
        method:  'GET',
        url:     PATIENTS_URL,
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(restoredRes.statusCode).toBe(200);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 12. Regular ADMIN cannot reach old TX-03 /admin/subscriptions endpoint
  // ═══════════════════════════════════════════════════════════════════════════
  describe('TX-03 endpoint security fix', () => {
    it('regular ADMIN gets 403 on GET /api/v1/admin/subscriptions/:clinicId', async () => {
      const { res: regRes, payload } = await registerClinic(app);
      const clinicId = JSON.parse(regRes.body).data.clinic.id;
      const { token } = await login(app, payload.admin_email);

      const res = await app.inject({
        method:  'GET',
        url:     SUB_URL(clinicId),
        headers: { Authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(403);
    });

    it('regular ADMIN gets 403 on PATCH /api/v1/admin/subscriptions/:clinicId', async () => {
      const { res: regRes, payload } = await registerClinic(app);
      const clinicId = JSON.parse(regRes.body).data.clinic.id;
      const { token } = await login(app, payload.admin_email);

      const res = await app.inject({
        method:  'PATCH',
        url:     SUB_URL(clinicId),
        headers: { Authorization: `Bearer ${token}` },
        payload: { status: 'suspended' },
      });

      expect(res.statusCode).toBe(403);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 13. Regular ADMIN cannot reach admin-super routes
  // ═══════════════════════════════════════════════════════════════════════════
  describe('Admin-Super route access control', () => {
    it('regular ADMIN gets 403 on GET /api/v1/admin-super/clinics', async () => {
      const { payload } = await registerClinic(app);
      const { token }   = await login(app, payload.admin_email);

      const res = await app.inject({
        method:  'GET',
        url:     SUPER_LIST_URL,
        headers: { Authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(403);
    });

    it('regular ADMIN gets 403 on PATCH /api/v1/admin-super/clinics/:id/subscription', async () => {
      const { res: regRes, payload } = await registerClinic(app);
      const clinicId = JSON.parse(regRes.body).data.clinic.id;
      const { token } = await login(app, payload.admin_email);

      const res = await app.inject({
        method:  'PATCH',
        url:     SUPER_SUB_URL(clinicId),
        headers: { Authorization: `Bearer ${token}` },
        payload: { status: 'active' },
      });

      expect(res.statusCode).toBe(403);
    });

    it('unauthenticated request to admin-super routes gets 401', async () => {
      const res = await app.inject({ method: 'GET', url: SUPER_LIST_URL });
      expect(res.statusCode).toBe(401);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 14. ADMIN_SUPER hitting a clinic-scoped route gets 403
  // ═══════════════════════════════════════════════════════════════════════════
  describe('ADMIN_SUPER isolation', () => {
    it('ADMIN_SUPER cannot access clinic-scoped routes and gets 403', async () => {
      const res = await app.inject({
        method:  'GET',
        url:     PATIENTS_URL,
        headers: { Authorization: `Bearer ${superAdminToken}` },
      });

      expect(res.statusCode).toBe(403);
      const body = JSON.parse(res.body);
      expect(body.error).toMatch(/admin-super/i);
    });
  });
});
