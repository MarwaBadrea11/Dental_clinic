/**
 * TX-08: Clinic Isolation Tests for Staff / Attendance / Salary Module
 *
 * Proves that staff records, attendance logs, salary records, dashboard stats,
 * and the payroll report are all scoped to the requesting clinic — a user
 * authenticated against Clinic A cannot see, modify, or aggregate data
 * that belongs to Clinic B.
 *
 * Pattern: identical to TX-07 (inventory.isolation.test.js) and TX-03
 * (appointments.isolation.test.js) — real clinics, real JWT login, real HTTP.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../../app.js';
import bcrypt from 'bcrypt';

describe('TX-08: Clinic Isolation — Staff / Attendance / Salary Module', () => {
  let app;
  let db;

  let clinicA;
  let clinicB;
  let tokenA;
  let tokenB;

  // Staff members seeded per test
  let staffA;
  let staffB;

  beforeAll(async () => {
    app = await buildApp();
    db = app.db;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(async () => {
    // ── Cleanup (FK-aware order) ──────────────────────────────────────────────
    // salary_records and attendance_logs reference staff; staff references clinics/users.
    // Use whereIn with a subquery so multiple matching staff rows don't cause errors.
    const tx08StaffIds = await db('staff')
      .where('full_name', 'like', 'TX08Staff%')
      .pluck('id');

    if (tx08StaffIds.length > 0) {
      await db('salary_records').whereIn('staff_id', tx08StaffIds).del();
      await db('attendance_logs').whereIn('staff_id', tx08StaffIds).del();
      await db('staff').whereIn('id', tx08StaffIds).del();
    }
    await db('users').where('email', 'like', 'tx08-staff-%').del();
    await db('clinics').where('slug', 'like', 'tx08-staff-%').del();

    // ── Create two isolated clinics ───────────────────────────────────────────
    [clinicA] = await db('clinics')
      .insert({ name: 'TX08 Staff Clinic A', slug: 'tx08-staff-a' })
      .returning('*');
    [clinicB] = await db('clinics')
      .insert({ name: 'TX08 Staff Clinic B', slug: 'tx08-staff-b' })
      .returning('*');

    // TX-03: Insert subscriptions so attachClinicContext passes the subscription check
    await db('subscriptions').insert([
      { clinic_id: clinicA.id, plan: 'professional', status: 'active', trial_ends_at: null },
      { clinic_id: clinicB.id, plan: 'professional', status: 'active', trial_ends_at: null },
    ]);

    const password_hash = await bcrypt.hash('password123', 12);

    // One ADMIN user per clinic (staff:* permission)
    await db('users').insert({
      username: 'tx08-staff-admin-a',
      email: 'tx08-staff-admin-a@test.local',
      password_hash,
      role: 'ADMIN',
      clinic_id: clinicA.id,
      is_active: true,
    });
    await db('users').insert({
      username: 'tx08-staff-admin-b',
      email: 'tx08-staff-admin-b@test.local',
      password_hash,
      role: 'ADMIN',
      clinic_id: clinicB.id,
      is_active: true,
    });

    // ── Login to get real JWTs ────────────────────────────────────────────────
    const loginA = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'tx08-staff-admin-a@test.local', password: 'password123' },
    });
    tokenA = JSON.parse(loginA.body).data.accessToken;

    const loginB = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'tx08-staff-admin-b@test.local', password: 'password123' },
    });
    tokenB = JSON.parse(loginB.body).data.accessToken;

    // ── Seed one staff member per clinic directly in DB ───────────────────────
    // Actual staff table columns (from migration): full_name, role, phone,
    // email, shift_start, shift_end, base_salary, status, clinic_id.
    // There is no hire_date column.
    [staffA] = await db('staff')
      .insert({
        clinic_id: clinicA.id,
        full_name: 'TX08StaffMemberA',
        email: 'tx08-staff-member-a@clinic-a.local',
        phone: '+10000000001',
        role: 'doctor',
        status: 'active',
      })
      .returning('*');

    [staffB] = await db('staff')
      .insert({
        clinic_id: clinicB.id,
        full_name: 'TX08StaffMemberB',
        email: 'tx08-staff-member-b@clinic-b.local',
        phone: '+10000000002',
        role: 'receptionist',
        status: 'active',
      })
      .returning('*');
  });

  // ══════════════════════════════════════════════════════════════════════════
  // STAFF CRUD
  // ══════════════════════════════════════════════════════════════════════════

  describe('GET /api/v1/staff (List)', () => {
    it('should return ONLY Clinic A staff when authenticated as Clinic A', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/staff',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.map((s) => s.id);
      expect(ids).toContain(staffA.id);
      expect(ids).not.toContain(staffB.id);
    });

    it('should return ONLY Clinic B staff when authenticated as Clinic B', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/staff',
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.map((s) => s.id);
      expect(ids).toContain(staffB.id);
      expect(ids).not.toContain(staffA.id);
    });
  });

  describe('GET /api/v1/staff/:id (Get single)', () => {
    it('should return staff member when requesting from SAME clinic', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/staff/${staffA.id}`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).data.id).toBe(staffA.id);
    });

    it('🔒 ISOLATION TEST: should return 404 when Clinic B requests Clinic A staff by ID', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/staff/${staffA.id}`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe('POST /api/v1/staff (Create)', () => {
    it('should create staff member in the correct clinic', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/staff',
        headers: { Authorization: `Bearer ${tokenA}` },
        payload: {
          full_name: 'TX08StaffNewMember',
          email: 'tx08-staff-new@clinic-a.local',
          phone: '+10000000099',
          role: 'nurse',
          status: 'active',
        },
      });
      expect(res.statusCode).toBe(201);
      const created = JSON.parse(res.body).data;
      expect(created.clinic_id).toBe(clinicA.id);
    });
  });

  describe('PUT /api/v1/staff/:id (Update)', () => {
    it('should update staff member when from SAME clinic', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: `/api/v1/staff/${staffA.id}`,
        headers: { Authorization: `Bearer ${tokenA}` },
        payload: { status: 'on-leave' },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).data.status).toBe('on-leave');
    });

    it('🔒 ISOLATION TEST: should return 404 when Clinic B tries to update Clinic A staff', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: `/api/v1/staff/${staffA.id}`,
        headers: { Authorization: `Bearer ${tokenB}` },
        payload: { status: 'inactive' },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe('DELETE /api/v1/staff/:id (Soft-delete)', () => {
    it('should soft-delete staff from SAME clinic', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/v1/staff/${staffA.id}`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
    });

    it('🔒 ISOLATION TEST: should return 404 when Clinic B tries to delete Clinic A staff', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/v1/staff/${staffB.id}`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // ATTENDANCE
  // ══════════════════════════════════════════════════════════════════════════

  describe('Attendance isolation', () => {
    let attendanceA;

    beforeEach(async () => {
      // Seed one attendance log for Clinic A's staff member
      [attendanceA] = await db('attendance_logs')
        .insert({
          clinic_id: clinicA.id,
          staff_id: staffA.id,
          log_date: '2026-09-01',
          status: 'present',
          check_in: '08:00',
          check_out: '17:00',
        })
        .returning('*');
    });

    it('GET /attendance — Clinic A sees only its own logs', async () => {
      // Also seed a Clinic B attendance log to confirm it is excluded
      await db('attendance_logs').insert({
        clinic_id: clinicB.id,
        staff_id: staffB.id,
        log_date: '2026-09-01',
        status: 'present',
        check_in: '09:00',
        check_out: '18:00',
      });

      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/staff/attendance',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.attendance.map((l) => l.id);
      expect(ids).toContain(attendanceA.id);
      // staffB's log must not appear
      const staffIds = JSON.parse(res.body).data.attendance.map((l) => l.staff_id);
      expect(staffIds).not.toContain(staffB.id);
    });

    it('🔒 ISOLATION TEST: Clinic B cannot update Clinic A attendance log', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: `/api/v1/staff/attendance/${attendanceA.id}`,
        headers: { Authorization: `Bearer ${tokenB}` },
        payload: { status: 'absent' },
      });
      expect(res.statusCode).toBe(404);
    });

    it('🔒 ISOLATION TEST: Clinic B cannot delete Clinic A attendance log', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/v1/staff/attendance/${attendanceA.id}`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(res.statusCode).toBe(404);
    });

    it('POST /attendance — log is created under the requesting clinic', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/staff/attendance',
        headers: { Authorization: `Bearer ${tokenA}` },
        payload: {
          staff_id: staffA.id,
          log_date: '2026-09-10',
          status: 'present',
          check_in: '08:30',
          check_out: '17:30',
        },
      });
      expect(res.statusCode).toBe(201);
      const created = JSON.parse(res.body).data;
      expect(created.clinic_id).toBe(clinicA.id);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // SALARY RECORDS
  // ══════════════════════════════════════════════════════════════════════════

  describe('Salary records isolation', () => {
    let salaryA;

    beforeEach(async () => {
      [salaryA] = await db('salary_records')
        .insert({
          clinic_id: clinicA.id,
          staff_id: staffA.id,
          month: 9,
          year: 2026,
          base_salary: 5000,
          bonus: 500,
          deductions: 200,
          net_salary: 5300,
        })
        .returning('*');
    });

    it('GET /salary — Clinic A sees only its own records', async () => {
      // Seed a Clinic B salary record to confirm exclusion
      await db('salary_records').insert({
        clinic_id: clinicB.id,
        staff_id: staffB.id,
        month: 9,
        year: 2026,
        base_salary: 4000,
        bonus: 0,
        deductions: 100,
        net_salary: 3900,
      });

      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/staff/salary',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const staffIds = JSON.parse(res.body).data.records.map((r) => r.staff_id);
      expect(staffIds).toContain(staffA.id);
      expect(staffIds).not.toContain(staffB.id);
    });

    it('🔒 ISOLATION TEST: Clinic B cannot update Clinic A salary record', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: `/api/v1/staff/salary/${salaryA.id}`,
        headers: { Authorization: `Bearer ${tokenB}` },
        payload: { bonus: 9999 },
      });
      expect(res.statusCode).toBe(404);
    });

    it('🔒 ISOLATION TEST: Clinic B cannot delete Clinic A salary record', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/v1/staff/salary/${salaryA.id}`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(res.statusCode).toBe(404);
    });

    it('POST /salary — record is created under the requesting clinic', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/staff/salary',
        headers: { Authorization: `Bearer ${tokenA}` },
        payload: {
          staff_id: staffA.id,
          month: 10,
          year: 2026,
          base_salary: 5000,
          bonus: 0,
          deductions: 0,
        },
      });
      expect(res.statusCode).toBe(201);
      expect(JSON.parse(res.body).data.clinic_id).toBe(clinicA.id);
    });

    it('GET /salary/summary/:year/:month — returns only this clinic\'s records', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/staff/salary/summary/2026/9',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body).data;
      const staffIds = body.records.map((r) => r.staff_id);
      expect(staffIds).toContain(staffA.id);
      expect(staffIds).not.toContain(staffB.id);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // DASHBOARD STATS
  // ══════════════════════════════════════════════════════════════════════════

  describe('GET /api/v1/staff/dashboard-stats', () => {
    it('should count ONLY Clinic A staff in dashboard stats', async () => {
      const resA = await app.inject({
        method: 'GET',
        url: '/api/v1/staff/dashboard-stats',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(resA.statusCode).toBe(200);
      const statsA = JSON.parse(resA.body).data;

      const resB = await app.inject({
        method: 'GET',
        url: '/api/v1/staff/dashboard-stats',
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(resB.statusCode).toBe(200);
      const statsB = JSON.parse(resB.body).data;

      // Each clinic seeded exactly 1 active staff member
      expect(statsA.total).toBe(1);
      expect(statsB.total).toBe(1);

      // Clinic A total must not include Clinic B's staff member
      // (if they leaked, total would be 2 for both)
      expect(statsA.total).not.toBe(2);
      expect(statsB.total).not.toBe(2);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // PAYROLL REPORT — the critical leak closed in TX-08
  // ══════════════════════════════════════════════════════════════════════════

  describe('GET /api/v1/reports/payroll — payrollSummary() isolation', () => {
    beforeEach(async () => {
      // Clinic A: one salary record with a distinctive net salary
      await db('salary_records').insert({
        clinic_id: clinicA.id,
        staff_id: staffA.id,
        month: 8,
        year: 2026,
        base_salary: 77777,
        bonus: 0,
        deductions: 0,
        net_salary: 77777,
      });

      // Clinic B: a different salary record
      await db('salary_records').insert({
        clinic_id: clinicB.id,
        staff_id: staffB.id,
        month: 8,
        year: 2026,
        base_salary: 11111,
        bonus: 0,
        deductions: 0,
        net_salary: 11111,
      });
    });

    it('🔒 PAYROLL LEAK TEST: Clinic B must NOT see Clinic A payroll totals', async () => {
      const resA = await app.inject({
        method: 'GET',
        url: '/api/v1/reports/payroll?month=2026-08',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(resA.statusCode).toBe(200);
      const bodyA = JSON.parse(resA.body).data;
      // Clinic A total_base should be 77777
      expect(Number(bodyA.totals.total_base)).toBe(77777);

      const resB = await app.inject({
        method: 'GET',
        url: '/api/v1/reports/payroll?month=2026-08',
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(resB.statusCode).toBe(200);
      const bodyB = JSON.parse(resB.body).data;
      // Clinic B total_base should be 11111 — NOT 77777 and NOT 88888 (sum of both)
      expect(Number(bodyB.totals.total_base)).toBe(11111);
      expect(Number(bodyB.totals.total_base)).not.toBe(77777);
      expect(Number(bodyB.totals.total_base)).not.toBe(88888);
    });

    it('Clinic A payroll report only lists Clinic A staff members', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/reports/payroll?month=2026-08',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body).data;
      const staffIds = body.records.map((r) => r.staff_id);
      expect(staffIds).toContain(staffA.id);
      expect(staffIds).not.toContain(staffB.id);
    });
  });
});
