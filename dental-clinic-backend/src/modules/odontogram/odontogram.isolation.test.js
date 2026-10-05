/**
 * TX-09: Clinic Isolation Tests for Odontogram Module
 *
 * Proves that dental chart data (odontogram + odontogram_history) is scoped
 * to the requesting clinic — a user authenticated against Clinic A cannot
 * read or mutate the dental chart of a patient belonging to Clinic B, even
 * if they know or guess the patient's UUID.
 *
 * Attack vector covered:
 *   odontogram is gated only by patient_id. Without clinic isolation a caller
 *   from Clinic B can read/overwrite Clinic A's dental chart by supplying a
 *   valid patient UUID that belongs to Clinic A.
 *
 * Pattern: identical to TX-08 (staff.isolation.test.js) and TX-04
 * (treatments.isolation.test.js) — real clinics, real JWT login, real HTTP.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../../app.js';
import bcrypt from 'bcrypt';

describe('TX-09: Clinic Isolation — Odontogram Module', () => {
  let app;
  let db;

  let clinicA;
  let clinicB;
  let tokenA;
  let tokenB;

  // Patients seeded per test
  let patientA;
  let patientB;

  beforeAll(async () => {
    app = await buildApp();
    db = app.db;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(async () => {
    // ── Cleanup (FK-aware order) ──────────────────────────────────────────────
    // odontogram_history → odontogram → patients → users → clinics
    // Use patient_id subquery to catch all rows seeded for these test patients.
    const tx09PatientIds = await db('patients')
      .where('first_name', 'like', 'TX09Odonto%')
      .pluck('id');

    if (tx09PatientIds.length > 0) {
      await db('odontogram_history').whereIn('patient_id', tx09PatientIds).del();
      await db('odontogram').whereIn('patient_id', tx09PatientIds).del();
      await db('patients').whereIn('id', tx09PatientIds).del();
    }
    await db('users').where('email', 'like', 'tx09-odonto-%').del();
    await db('clinics').where('slug', 'like', 'tx09-odonto-%').del();

    // ── Create two isolated clinics ───────────────────────────────────────────
    [clinicA] = await db('clinics')
      .insert({ name: 'TX09 Odonto Clinic A', slug: 'tx09-odonto-a' })
      .returning('*');
    [clinicB] = await db('clinics')
      .insert({ name: 'TX09 Odonto Clinic B', slug: 'tx09-odonto-b' })
      .returning('*');

    // TX-03: Insert subscriptions so attachClinicContext passes the subscription check
    await db('subscriptions').insert([
      { clinic_id: clinicA.id, plan: 'professional', status: 'active', trial_ends_at: null },
      { clinic_id: clinicB.id, plan: 'professional', status: 'active', trial_ends_at: null },
    ]);

    const password_hash = await bcrypt.hash('password123', 12);

    // One DENTIST user per clinic (DENTIST has odontogram:* permission)
    await db('users').insert({
      username: 'tx09-odonto-dentist-a',
      email: 'tx09-odonto-dentist-a@test.local',
      password_hash,
      role: 'DENTIST',
      clinic_id: clinicA.id,
      is_active: true,
    });
    await db('users').insert({
      username: 'tx09-odonto-dentist-b',
      email: 'tx09-odonto-dentist-b@test.local',
      password_hash,
      role: 'DENTIST',
      clinic_id: clinicB.id,
      is_active: true,
    });

    // ── Login to get real JWTs ────────────────────────────────────────────────
    const loginA = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'tx09-odonto-dentist-a@test.local', password: 'password123' },
    });
    tokenA = JSON.parse(loginA.body).data.accessToken;

    const loginB = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'tx09-odonto-dentist-b@test.local', password: 'password123' },
    });
    tokenB = JSON.parse(loginB.body).data.accessToken;

    // ── Seed one patient per clinic directly in DB ────────────────────────────
    [patientA] = await db('patients')
      .insert({
        clinic_id: clinicA.id,
        first_name: 'TX09OdontoPatient',
        last_name: 'ClinicA',
        date_of_birth: '1990-01-01',
        gender: 'male',
        national_id: 'TX09ODONTO-A-001',
        phone: '+10000009001',
      })
      .returning('*');

    [patientB] = await db('patients')
      .insert({
        clinic_id: clinicB.id,
        first_name: 'TX09OdontoPatient',
        last_name: 'ClinicB',
        date_of_birth: '1991-02-02',
        gender: 'female',
        national_id: 'TX09ODONTO-B-001',
        phone: '+10000009002',
      })
      .returning('*');
  });

  // ══════════════════════════════════════════════════════════════════════════
  // POST — init chart (creates odontogram row)
  // ══════════════════════════════════════════════════════════════════════════

  describe('POST /api/v1/patients/:patientId/odontogram (Init chart)', () => {
    it('should initialise a chart for a patient in the SAME clinic', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/patients/${patientA.id}/odontogram`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body);
      expect(body.data.patient_id).toBe(patientA.id);
      // All 32 FDI teeth should be in the response
      expect(Object.keys(body.data.teeth).length).toBe(32);
    });

    it('should stamp the created odontogram row with the correct clinic_id', async () => {
      await app.inject({
        method: 'POST',
        url: `/api/v1/patients/${patientA.id}/odontogram`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      const row = await db('odontogram').where({ patient_id: patientA.id }).first();
      expect(row).toBeDefined();
      expect(row.clinic_id).toBe(clinicA.id);
    });

    it('🔒 ISOLATION TEST: Clinic B cannot initialise a chart for Clinic A patient', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/patients/${patientA.id}/odontogram`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // GET — read chart
  // ══════════════════════════════════════════════════════════════════════════

  describe('GET /api/v1/patients/:patientId/odontogram (Get chart)', () => {
    beforeEach(async () => {
      // Pre-seed a chart for patientA so GET has something to return
      await db('odontogram').insert({
        patient_id: patientA.id,
        clinic_id: clinicA.id,
        teeth: JSON.stringify({}),
      });
    });

    it('should return the chart for a patient in the SAME clinic', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/patients/${patientA.id}/odontogram`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).data.patient_id).toBe(patientA.id);
    });

    it('🔒 ISOLATION TEST: Clinic B cannot read Clinic A patient chart via patient_id', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/patients/${patientA.id}/odontogram`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(res.statusCode).toBe(404);
    });

    it('🔒 ISOLATION TEST: Clinic A cannot read Clinic B patient chart via patient_id', async () => {
      // Seed a chart for patientB
      await db('odontogram').insert({
        patient_id: patientB.id,
        clinic_id: clinicB.id,
        teeth: JSON.stringify({}),
      });

      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/patients/${patientB.id}/odontogram`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // PATCH — update single tooth
  // ══════════════════════════════════════════════════════════════════════════

  describe('PATCH /api/v1/patients/:patientId/odontogram/:toothNumber (Update tooth)', () => {
    beforeEach(async () => {
      await db('odontogram').insert({
        patient_id: patientA.id,
        clinic_id: clinicA.id,
        teeth: JSON.stringify({}),
      });
    });

    it('should update a tooth for a patient in the SAME clinic', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/v1/patients/${patientA.id}/odontogram/11`,
        headers: { Authorization: `Bearer ${tokenA}` },
        payload: { status: 'FILLED', notes: 'composite', surfaces: ['O'] },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).data.tooth_number).toBe('11');
      expect(JSON.parse(res.body).data.status).toBe('FILLED');
    });

    it('should stamp history rows with the correct clinic_id', async () => {
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/patients/${patientA.id}/odontogram/11`,
        headers: { Authorization: `Bearer ${tokenA}` },
        payload: { status: 'FILLED', notes: null, surfaces: [] },
      });
      const hist = await db('odontogram_history')
        .where({ patient_id: patientA.id, tooth_number: '11' })
        .first();
      expect(hist).toBeDefined();
      expect(hist.clinic_id).toBe(clinicA.id);
    });

    it('🔒 ISOLATION TEST: Clinic B cannot update a tooth on Clinic A patient', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/v1/patients/${patientA.id}/odontogram/11`,
        headers: { Authorization: `Bearer ${tokenB}` },
        payload: { status: 'MISSING', notes: null, surfaces: [] },
      });
      expect(res.statusCode).toBe(404);
    });

    it('🔒 ISOLATION TEST: Cross-clinic patch must not create a history row', async () => {
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/patients/${patientA.id}/odontogram/11`,
        headers: { Authorization: `Bearer ${tokenB}` },
        payload: { status: 'MISSING', notes: null, surfaces: [] },
      });
      const hist = await db('odontogram_history')
        .where({ patient_id: patientA.id })
        .count('* as count')
        .first();
      expect(Number(hist.count)).toBe(0);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // PATCH — batch update
  // ══════════════════════════════════════════════════════════════════════════

  describe('PATCH /api/v1/patients/:patientId/odontogram/batch (Batch update)', () => {
    beforeEach(async () => {
      await db('odontogram').insert({
        patient_id: patientA.id,
        clinic_id: clinicA.id,
        teeth: JSON.stringify({}),
      });
    });

    it('should batch-update teeth for a patient in the SAME clinic', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/v1/patients/${patientA.id}/odontogram/batch`,
        headers: { Authorization: `Bearer ${tokenA}` },
        payload: {
          teeth: {
            '11': { status: 'FILLED', notes: null, surfaces: [] },
            '21': { status: 'CROWNED', notes: 'PFM', surfaces: [] },
          },
        },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).data.updated).toBe(2);
    });

    it('🔒 ISOLATION TEST: Clinic B cannot batch-update Clinic A patient chart', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/v1/patients/${patientA.id}/odontogram/batch`,
        headers: { Authorization: `Bearer ${tokenB}` },
        payload: {
          teeth: {
            '11': { status: 'MISSING', notes: null, surfaces: [] },
          },
        },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // GET — history
  // ══════════════════════════════════════════════════════════════════════════

  describe('GET /api/v1/patients/:patientId/odontogram/history (Get history)', () => {
    beforeEach(async () => {
      // Seed a chart and a history entry for patientA
      await db('odontogram').insert({
        patient_id: patientA.id,
        clinic_id: clinicA.id,
        teeth: JSON.stringify({}),
      });
      await db('odontogram_history').insert({
        patient_id: patientA.id,
        clinic_id: clinicA.id,
        tooth_number: '11',
        previous_state: JSON.stringify({ status: 'HEALTHY', notes: null, surfaces: [] }),
        new_state: JSON.stringify({ status: 'FILLED', notes: null, surfaces: [] }),
      });
    });

    it('should return history for a patient in the SAME clinic', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/patients/${patientA.id}/odontogram/history`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const history = JSON.parse(res.body).data;
      expect(Array.isArray(history)).toBe(true);
      expect(history.length).toBeGreaterThan(0);
      expect(history[0].patient_id).toBe(patientA.id);
    });

    it('🔒 ISOLATION TEST: Clinic B cannot read Clinic A patient odontogram history', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/patients/${patientA.id}/odontogram/history`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(res.statusCode).toBe(404);
    });

    it('🔒 ISOLATION TEST: Clinic A history must not include Clinic B patient records', async () => {
      // Seed a chart + history for patientB
      await db('odontogram').insert({
        patient_id: patientB.id,
        clinic_id: clinicB.id,
        teeth: JSON.stringify({}),
      });
      await db('odontogram_history').insert({
        patient_id: patientB.id,
        clinic_id: clinicB.id,
        tooth_number: '11',
        previous_state: JSON.stringify({ status: 'HEALTHY', notes: null, surfaces: [] }),
        new_state: JSON.stringify({ status: 'EXTRACTED', notes: null, surfaces: [] }),
      });

      // Clinic A requests its own patient's history — should NOT see Clinic B entries
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/patients/${patientA.id}/odontogram/history`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const patientIds = JSON.parse(res.body).data.map((h) => h.patient_id);
      expect(patientIds).not.toContain(patientB.id);
    });
  });
});
