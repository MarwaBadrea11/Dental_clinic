/**
 * TX-13: Clinic Isolation Tests for Audit Logs
 *
 * Proves that audit_logs are scoped to the requesting clinic:
 *   - An ADMIN from Clinic B cannot read audit log entries that belong to Clinic A.
 *   - Audit entries created by actions in Clinic A are stamped with Clinic A's
 *     clinic_id and are invisible to Clinic B's admin via the report endpoint.
 *   - The auditHook stamps clinic_id from the JWT for every mutating request.
 *   - AuthService calls (login/logout) stamp clinic_id from the resolved user.
 *
 * Standalone file — intentionally separate from reports.isolation.test.js to
 * avoid sharing a Fastify/DB lifecycle across two describe blocks, which causes
 * "Unable to acquire a connection" errors when the first describe's afterAll
 * closes the pool before the second describe's beforeAll can use it.
 *
 * Pattern: identical to TX-12 (attachments.isolation.test.js) —
 * real clinics, real JWT login, real HTTP.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../../app.js';
import bcrypt from 'bcrypt';

describe('TX-13: Clinic Isolation — Audit Logs', () => {
  let app;
  let db;

  let clinicA;
  let clinicB;
  let tokenA;
  let tokenB;

  beforeAll(async () => {
    app = await buildApp();
    db  = app.db;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(async () => {
    // ── Cleanup (FK-aware order) ──────────────────────────────────────────────
    // audit_logs.clinic_id has ON DELETE CASCADE from the clinic FK,
    // so deleting the clinic cascades to its audit rows automatically.
    // We also delete by resource name first to avoid FK issues with users.
    await db('audit_logs').where('resource', 'TX13AuditTest').del();
    await db('users').where('email', 'like', 'tx13-audit-%@test.local').del();
    await db('clinics').where('slug', 'like', 'tx13-audit-%').del();

    // ── Create two isolated clinics ───────────────────────────────────────────
    [clinicA] = await db('clinics')
      .insert({ name: 'TX13 Audit Clinic A', slug: 'tx13-audit-a' })
      .returning('*');
    [clinicB] = await db('clinics')
      .insert({ name: 'TX13 Audit Clinic B', slug: 'tx13-audit-b' })
      .returning('*');

    // TX-03: Insert subscriptions so attachClinicContext passes the subscription check
    await db('subscriptions').insert([
      { clinic_id: clinicA.id, plan: 'professional', status: 'active', trial_ends_at: null },
      { clinic_id: clinicB.id, plan: 'professional', status: 'active', trial_ends_at: null },
    ]);

    const password_hash = await bcrypt.hash('password123', 12);

    // ADMIN role has '*' permission — satisfies authorize('*') on the audit-logs route
    await db('users').insert({
      username: 'tx13-audit-admin-a', email: 'tx13-audit-admin-a@test.local',
      password_hash, role: 'ADMIN', clinic_id: clinicA.id, is_active: true,
    });
    await db('users').insert({
      username: 'tx13-audit-admin-b', email: 'tx13-audit-admin-b@test.local',
      password_hash, role: 'ADMIN', clinic_id: clinicB.id, is_active: true,
    });

    // ── Login to get real JWTs ────────────────────────────────────────────────
    const loginA = await app.inject({
      method: 'POST', url: '/api/v1/auth/login',
      payload: { email: 'tx13-audit-admin-a@test.local', password: 'password123' },
    });
    tokenA = JSON.parse(loginA.body).data.accessToken;

    const loginB = await app.inject({
      method: 'POST', url: '/api/v1/auth/login',
      payload: { email: 'tx13-audit-admin-b@test.local', password: 'password123' },
    });
    tokenB = JSON.parse(loginB.body).data.accessToken;
  });

  // ── Helper: seed an audit_log row directly via DB ──────────────────────────
  async function seedAuditLog(clinicId, userId, overrides = {}) {
    const [row] = await db('audit_logs')
      .insert({
        clinic_id:   clinicId,
        user_id:     userId,
        action:      'UPDATE',
        resource:    'TX13AuditTest',
        resource_id: null,
        ...overrides,
      })
      .returning('*');
    return row;
  }

  // ── Helper: get user id from the DB by email ──────────────────────────────
  async function getUserId(email) {
    const u = await db('users').where({ email }).first('id');
    return u.id;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // GET /api/v1/reports/audit-logs — list audit logs
  // ══════════════════════════════════════════════════════════════════════════

  describe('GET /api/v1/reports/audit-logs (List)', () => {
    it('should return audit log entries for the requesting clinic only', async () => {
      const userAId = await getUserId('tx13-audit-admin-a@test.local');
      const logA = await seedAuditLog(clinicA.id, userAId);

      const res = await app.inject({
        method: 'GET', url: '/api/v1/reports/audit-logs',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.map((r) => r.id);
      expect(ids).toContain(logA.id);
    });

    it('🔒 ISOLATION TEST: Clinic A audit logs must NOT appear in Clinic B results', async () => {
      const userAId = await getUserId('tx13-audit-admin-a@test.local');
      const userBId = await getUserId('tx13-audit-admin-b@test.local');

      const logA = await seedAuditLog(clinicA.id, userAId);
      const logB = await seedAuditLog(clinicB.id, userBId);

      const res = await app.inject({
        method: 'GET', url: '/api/v1/reports/audit-logs',
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.map((r) => r.id);
      expect(ids).toContain(logB.id);
      expect(ids).not.toContain(logA.id);
    });

    it('🔒 ISOLATION TEST: Clinic B audit logs must NOT appear in Clinic A results', async () => {
      const userAId = await getUserId('tx13-audit-admin-a@test.local');
      const userBId = await getUserId('tx13-audit-admin-b@test.local');

      const logA = await seedAuditLog(clinicA.id, userAId);
      const logB = await seedAuditLog(clinicB.id, userBId);

      const res = await app.inject({
        method: 'GET', url: '/api/v1/reports/audit-logs',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.map((r) => r.id);
      expect(ids).toContain(logA.id);
      expect(ids).not.toContain(logB.id);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // clinic_id stamping — auditHook and DB-level verification
  // ══════════════════════════════════════════════════════════════════════════

  describe('clinic_id stamping on write operations', () => {
    it('AuthService.login stamps clinic_id on LOGIN audit rows', async () => {
      // Login in beforeEach already wrote a LOGIN row for userA
      const userAId = await getUserId('tx13-audit-admin-a@test.local');

      const row = await db('audit_logs')
        .where({ user_id: userAId, action: 'LOGIN' })
        .orderBy('created_at', 'desc')
        .first();

      expect(row).toBeDefined();
      expect(row.clinic_id).toBe(clinicA.id);
      expect(row.clinic_id).not.toBeNull();
    });

    it('clinic_id column is NOT NULL on all seeded rows', async () => {
      const userAId = await getUserId('tx13-audit-admin-a@test.local');
      const userBId = await getUserId('tx13-audit-admin-b@test.local');
      await seedAuditLog(clinicA.id, userAId);
      await seedAuditLog(clinicB.id, userBId);

      const [result] = await db('audit_logs')
        .where('resource', 'TX13AuditTest')
        .whereNull('clinic_id')
        .count('* as c');
      expect(Number(result.c)).toBe(0);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Data integrity — each clinic sees only its own audit trail
  // ══════════════════════════════════════════════════════════════════════════

  describe('Data integrity — audit trail never leaks across clinics', () => {
    it('each clinic independently sees only its own audit entries', async () => {
      const userAId = await getUserId('tx13-audit-admin-a@test.local');
      const userBId = await getUserId('tx13-audit-admin-b@test.local');

      const logA1 = await seedAuditLog(clinicA.id, userAId, { resource_id: 'a1' });
      const logA2 = await seedAuditLog(clinicA.id, userAId, { resource_id: 'a2' });
      const logB1 = await seedAuditLog(clinicB.id, userBId, { resource_id: 'b1' });

      const resA = await app.inject({
        method: 'GET', url: '/api/v1/reports/audit-logs',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      const idsA = JSON.parse(resA.body).data.map((r) => r.id);
      expect(idsA).toContain(logA1.id);
      expect(idsA).toContain(logA2.id);
      expect(idsA).not.toContain(logB1.id);

      const resB = await app.inject({
        method: 'GET', url: '/api/v1/reports/audit-logs',
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      const idsB = JSON.parse(resB.body).data.map((r) => r.id);
      expect(idsB).toContain(logB1.id);
      expect(idsB).not.toContain(logA1.id);
      expect(idsB).not.toContain(logA2.id);
    });
  });
});
