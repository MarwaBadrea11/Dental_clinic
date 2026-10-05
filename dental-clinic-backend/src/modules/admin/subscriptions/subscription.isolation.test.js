/**
 * TX-03: Subscription Enforcement Tests
 *
 * Verifies that the subscription check in attachClinicContext correctly:
 *   1. Allows requests from clinics with status = 'active'.
 *   2. Allows requests from clinics on a valid (non-expired) trial.
 *   3. Blocks requests (HTTP 402) from clinics with status = 'suspended'.
 *   4. Blocks requests (HTTP 402) from clinics with status = 'cancelled'.
 *   5. Blocks requests (HTTP 402) from clinics whose trial has expired.
 *   6. Blocks requests (HTTP 402) when NO subscription row exists at all.
 *   7. Auth routes (/login, /register, /refresh) are never blocked regardless
 *      of subscription status — because they don't call attachClinicContext.
 *   8. The PATCH /api/v1/admin/subscriptions/:clinicId endpoint lets an ADMIN
 *      update a subscription (status, plan, trial_ends_at, notes).
 *   9. The admin endpoint rejects non-ADMIN roles with 403.
 *
 * NOTE on "new clinic auto-trial":
 *   There is currently no HTTP endpoint for creating a clinic. Clinic creation
 *   is done via seed scripts and direct DB inserts. The auto-trial behaviour
 *   (inserting a subscription row with status='trial' when a clinic is created)
 *   will be enforced at the application layer once a clinic-creation endpoint
 *   is built (planned for TX-04 / Admin-Super panel). Until then, this test
 *   covers the enforcement side: a clinic WITHOUT a subscription row is treated
 *   as suspended (402) — which is the safety-net that makes auto-trial on
 *   creation strictly necessary.
 *
 * Setup approach (matches existing isolation test pattern):
 *   - Two isolated clinics are created per test run (unique slugs/emails).
 *   - Subscription rows are inserted explicitly alongside the clinic rows,
 *     matching what the migration backfill does for existing clinics.
 *   - Login via real HTTP inject to get real JWTs.
 *   - All assertions go through the /api/v1/patients endpoint because it
 *     uses attachClinicContext and is guaranteed to hit the subscription check.
 *
 * Cleanup: beforeEach deletes only rows scoped to this file's unique prefixes.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../../../app.js';
import bcrypt from 'bcrypt';

// ─── Shared helpers ──────────────────────────────────────────────────────────

/** A protected endpoint that runs through attachClinicContext. */
const PROTECTED_URL = '/api/v1/patients';

/** Unique prefix for all rows created by this test file. */
const PREFIX = 'tx03-sub';

// ─── Test suite ──────────────────────────────────────────────────────────────

describe('TX-03: Subscription Enforcement', () => {
  let app;
  let db;
  // TX-04: ADMIN_SUPER token needed for /api/v1/admin/subscriptions/* tests
  // (those endpoints are now restricted to ADMIN_SUPER only).
  let adminSuperToken;

  beforeAll(async () => {
    app = await buildApp();
    db  = app.db;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  // ── Per-test cleanup ───────────────────────────────────────────────────────
  beforeEach(async () => {
    // Delete in FK-safe order: patients → users → subscriptions → clinics
    await db('patients')
      .whereIn('clinic_id', db('clinics').select('id').where('slug', 'LIKE', `${PREFIX}-%`))
      .del();
    await db('users').where('email', 'LIKE', `${PREFIX}-%`).del();
    await db('subscriptions')
      .whereIn('clinic_id', db('clinics').select('id').where('slug', 'LIKE', `${PREFIX}-%`))
      .del();
    await db('clinics').where('slug', 'LIKE', `${PREFIX}-%`).del();

    // Create a platform ADMIN_SUPER user for the admin-endpoint tests.
    const superEmail = `${PREFIX}-superadmin@test.local`;
    await db('users').where('email', superEmail).del();
    const superPw = await bcrypt.hash('SuperPass@1234', 10);
    await db('users').insert({
      username:      `${PREFIX}-superadmin`,
      email:         superEmail,
      password_hash: superPw,
      role:          'ADMIN_SUPER',
      clinic_id:     null,
      is_active:     true,
    });
    const superLogin = await app.inject({
      method:  'POST',
      url:     '/api/v1/auth/login',
      payload: { email: superEmail, password: 'SuperPass@1234' },
    });
    adminSuperToken = JSON.parse(superLogin.body).data?.accessToken ?? null;
  });

  // ── Setup helpers ──────────────────────────────────────────────────────────

  /**
   * Creates a clinic + subscription row + ADMIN user, then logs in.
   * Returns { clinic, user, token }.
   *
   * @param {string} suffix     Unique suffix appended to names/slugs/emails.
   * @param {object} subFields  Fields merged into the subscription insert.
   *                            Defaults produce an 'active' subscription.
   */
  async function createClinicWithSubscription(suffix, subFields = {}) {
    const slug  = `${PREFIX}-${suffix}`;
    const email = `${PREFIX}-${suffix}@test.local`;

    // 1. Create clinic
    const [clinic] = await db('clinics')
      .insert({ name: `TX03 Sub Clinic ${suffix}`, slug })
      .returning('*');

    // 2. Create subscription for this clinic
    await db('subscriptions').insert({
      clinic_id:     clinic.id,
      plan:          'professional',
      status:        'active',
      trial_ends_at: null,
      ...subFields,
    });

    // 3. Create ADMIN user in this clinic
    const password_hash = await bcrypt.hash('Pass@1234', 10);
    const [user] = await db('users')
      .insert({
        username:      `tx03-admin-${suffix}`,
        email,
        password_hash,
        role:          'ADMIN',
        clinic_id:     clinic.id,
        is_active:     true,
      })
      .returning('*');

    // 4. Login to get a real JWT
    const res  = await app.inject({
      method:  'POST',
      url:     '/api/v1/auth/login',
      payload: { email, password: 'Pass@1234' },
    });
    const body = JSON.parse(res.body);
    if (!body.success || !body.data?.accessToken) {
      throw new Error(`Login failed for ${suffix}: ${JSON.stringify(body)}`);
    }

    return { clinic, user, token: body.data.accessToken };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. Active subscription → allowed
  // ═══════════════════════════════════════════════════════════════════════════
  describe('Active subscription', () => {
    it('should allow requests when subscription status is "active"', async () => {
      const { token } = await createClinicWithSubscription('active', {
        status: 'active',
      });

      const res = await app.inject({
        method:  'GET',
        url:     PROTECTED_URL,
        headers: { Authorization: `Bearer ${token}` },
      });

      // 200 = passed the subscription gate; any data result is fine
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(true);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. Valid trial (future expiry) → allowed
  // ═══════════════════════════════════════════════════════════════════════════
  describe('Valid trial subscription', () => {
    it('should allow requests when trial_ends_at is in the future', async () => {
      const futureDate = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000); // +14 days

      const { token } = await createClinicWithSubscription('trial-valid', {
        status:        'trial',
        plan:          'trial',
        trial_ends_at: futureDate,
      });

      const res = await app.inject({
        method:  'GET',
        url:     PROTECTED_URL,
        headers: { Authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(true);
    });

    it('should allow requests when trial_ends_at is NULL (open-ended trial)', async () => {
      const { token } = await createClinicWithSubscription('trial-open', {
        status:        'trial',
        plan:          'trial',
        trial_ends_at: null,
      });

      const res = await app.inject({
        method:  'GET',
        url:     PROTECTED_URL,
        headers: { Authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(true);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. Suspended subscription → 402
  // ═══════════════════════════════════════════════════════════════════════════
  describe('Suspended subscription', () => {
    it('should return 402 when subscription status is "suspended"', async () => {
      const { token } = await createClinicWithSubscription('suspended', {
        status: 'suspended',
      });

      const res = await app.inject({
        method:  'GET',
        url:     PROTECTED_URL,
        headers: { Authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(402);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(false);
      expect(body.error).toMatch(/suspended/i);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 4. Cancelled subscription → 402
  // ═══════════════════════════════════════════════════════════════════════════
  describe('Cancelled subscription', () => {
    it('should return 402 when subscription status is "cancelled"', async () => {
      const { token } = await createClinicWithSubscription('cancelled', {
        status: 'cancelled',
      });

      const res = await app.inject({
        method:  'GET',
        url:     PROTECTED_URL,
        headers: { Authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(402);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(false);
      expect(body.error).toMatch(/cancelled/i);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 5. Expired trial → 402
  // ═══════════════════════════════════════════════════════════════════════════
  describe('Expired trial subscription', () => {
    it('should return 402 when trial_ends_at is in the past', async () => {
      const pastDate = new Date(Date.now() - 24 * 60 * 60 * 1000); // yesterday

      const { token } = await createClinicWithSubscription('trial-expired', {
        status:        'trial',
        plan:          'trial',
        trial_ends_at: pastDate,
      });

      const res = await app.inject({
        method:  'GET',
        url:     PROTECTED_URL,
        headers: { Authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(402);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(false);
      expect(body.error).toMatch(/trial/i);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 6. Missing subscription row → 402 (safety net)
  // ═══════════════════════════════════════════════════════════════════════════
  describe('Missing subscription row', () => {
    it('should return 402 when clinic has no subscription row at all', async () => {
      // Create a clinic + user WITHOUT inserting a subscriptions row.
      const slug  = `${PREFIX}-nosub`;
      const email = `${PREFIX}-nosub@test.local`;

      const [clinic] = await db('clinics')
        .insert({ name: 'TX03 Sub No-Sub Clinic', slug })
        .returning('*');

      const password_hash = await bcrypt.hash('Pass@1234', 10);
      await db('users').insert({
        username:      'tx03-admin-nosub',
        email,
        password_hash,
        role:          'ADMIN',
        clinic_id:     clinic.id,
        is_active:     true,
      });

      const loginRes = await app.inject({
        method:  'POST',
        url:     '/api/v1/auth/login',
        payload: { email, password: 'Pass@1234' },
      });
      const loginBody = JSON.parse(loginRes.body);
      // Login itself must succeed — no subscription check on auth routes.
      expect(loginRes.statusCode).toBe(200);
      expect(loginBody.success).toBe(true);
      const token = loginBody.data.accessToken;

      // Protected route must now fail — no subscription row.
      const res = await app.inject({
        method:  'GET',
        url:     PROTECTED_URL,
        headers: { Authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(402);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(false);
      expect(body.error).toMatch(/subscription/i);
    });

    it('proves auth routes are reachable even when subscription would block the clinic', async () => {
      // This is the same scenario as above but proves login itself is unaffected.
      // The 'nosub' clinic from the test above already proved login returns 200.
      // Here we explicitly test /register and /refresh are free of the gate.

      // /register requires no auth — just confirm it returns validation error, not 402
      const regRes = await app.inject({
        method:  'POST',
        url:     '/api/v1/auth/register',
        payload: {},
      });
      // 422 = validation error (no body supplied). NOT 402.
      expect(regRes.statusCode).toBe(422);
      expect(regRes.statusCode).not.toBe(402);

      // /refresh requires no auth — just confirm it returns validation/auth error, not 402
      const refRes = await app.inject({
        method:  'POST',
        url:     '/api/v1/auth/refresh',
        payload: {},
      });
      expect(refRes.statusCode).not.toBe(402);

      // /login with bad credentials returns 422 or 401, NOT 402
      const loginRes = await app.inject({
        method:  'POST',
        url:     '/api/v1/auth/login',
        payload: { email: 'nobody@example.com', password: 'wrong' },
      });
      expect([401, 422]).toContain(loginRes.statusCode);
      expect(loginRes.statusCode).not.toBe(402);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 7. Admin endpoint — GET reads subscription (TX-04: now requires ADMIN_SUPER)
  // ═══════════════════════════════════════════════════════════════════════════
  describe('PATCH /api/v1/admin/subscriptions/:clinicId', () => {
    it('GET returns the current subscription for a clinic', async () => {
      const { clinic } = await createClinicWithSubscription('admin-get', {
        status: 'active',
        plan:   'professional',
      });

      const res = await app.inject({
        method:  'GET',
        url:     `/api/v1/admin/subscriptions/${clinic.id}`,
        headers: { Authorization: `Bearer ${adminSuperToken}` },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(true);
      expect(body.data.subscription.status).toBe('active');
      expect(body.data.subscription.plan).toBe('professional');
      expect(body.data.clinic.id).toBe(clinic.id);
    });

    it('PATCH updates subscription status from active to suspended', async () => {
      const { clinic } = await createClinicWithSubscription('admin-patch', {
        status: 'active',
      });

      const res = await app.inject({
        method:  'PATCH',
        url:     `/api/v1/admin/subscriptions/${clinic.id}`,
        headers: { Authorization: `Bearer ${adminSuperToken}` },
        payload: { status: 'suspended' },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(true);
      expect(body.data.subscription.status).toBe('suspended');

      // Verify persisted to DB
      const row = await db('subscriptions').where({ clinic_id: clinic.id }).first();
      expect(row.status).toBe('suspended');
    });

    it('PATCH updates status, plan, and notes in one call', async () => {
      const { clinic } = await createClinicWithSubscription('admin-multi', {
        status: 'trial',
        plan:   'trial',
      });

      const res = await app.inject({
        method:  'PATCH',
        url:     `/api/v1/admin/subscriptions/${clinic.id}`,
        headers: { Authorization: `Bearer ${adminSuperToken}` },
        payload: {
          status: 'active',
          plan:   'professional',
          notes:  'Upgraded manually by admin during TX-03',
        },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.data.subscription.status).toBe('active');
      expect(body.data.subscription.plan).toBe('professional');
      expect(body.data.subscription.notes).toBe('Upgraded manually by admin during TX-03');
      // Transitioning to 'active' clears trial_ends_at automatically
      expect(body.data.subscription.trial_ends_at).toBeNull();
    });

    it('PATCH returns 422 when an invalid status value is supplied', async () => {
      const { clinic } = await createClinicWithSubscription('admin-invalid', {
        status: 'active',
      });

      const res = await app.inject({
        method:  'PATCH',
        url:     `/api/v1/admin/subscriptions/${clinic.id}`,
        headers: { Authorization: `Bearer ${adminSuperToken}` },
        payload: { status: 'pending' },  // not in the allowed enum
      });

      expect(res.statusCode).toBe(422);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(false);
    });

    it('PATCH returns 404 for a non-existent clinicId', async () => {
      const res = await app.inject({
        method:  'PATCH',
        url:     '/api/v1/admin/subscriptions/00000000-0000-0000-0000-000000000000',
        headers: { Authorization: `Bearer ${adminSuperToken}` },
        payload: { status: 'suspended' },
      });

      expect(res.statusCode).toBe(404);
    });

    it('🔒 Non-ADMIN role (DENTIST) is rejected with 403', async () => {
      const { clinic } = await createClinicWithSubscription('admin-rbac', {
        status: 'active',
      });

      // Create a DENTIST user in the same clinic
      const password_hash = await bcrypt.hash('Pass@1234', 10);
      const dentistEmail  = `${PREFIX}-dentist-rbac@test.local`;
      await db('users').insert({
        username:      'tx03-dentist-rbac',
        email:         dentistEmail,
        password_hash,
        role:          'DENTIST',
        clinic_id:     clinic.id,
        is_active:     true,
      });

      const loginRes = await app.inject({
        method:  'POST',
        url:     '/api/v1/auth/login',
        payload: { email: dentistEmail, password: 'Pass@1234' },
      });
      const dentistToken = JSON.parse(loginRes.body).data.accessToken;

      const res = await app.inject({
        method:  'PATCH',
        url:     `/api/v1/admin/subscriptions/${clinic.id}`,
        headers: { Authorization: `Bearer ${dentistToken}` },
        payload: { status: 'suspended' },
      });

      expect(res.statusCode).toBe(403);
    });
  });
});
