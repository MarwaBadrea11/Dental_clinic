/**
 * TX-11: Clinic Isolation Tests for Patient Notes Module
 *
 * Proves that patient notes are scoped to the requesting clinic:
 *   - A user from Clinic B cannot list, read, create, or delete notes
 *     that belong to a patient in Clinic A, even if they know the patient UUID.
 *   - Notes created via the API are stamped with the requesting clinic's id.
 *   - Cross-clinic access by patient_id returns 404 (patient guard fires first).
 *   - Cross-clinic access by note_id also returns 404 (clinic-scoped findById).
 *
 * Attack vectors covered:
 *   patient_notes was gated only by patient_id (a UUID). Without clinic
 *   isolation a caller from Clinic B can list/create/delete notes for a
 *   Clinic A patient by supplying a valid patient UUID that belongs to Clinic A.
 *
 * Pattern: identical to TX-10 (notifications.isolation.test.js) and TX-09
 * (odontogram.isolation.test.js) — real clinics, real JWT login, real HTTP.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../../app.js';
import bcrypt from 'bcrypt';

describe('TX-11: Clinic Isolation — Patient Notes Module', () => {
  let app;
  let db;

  let clinicA;
  let clinicB;
  let userA;
  let userB;
  let tokenA;
  let tokenB;
  // RECEPTIONIST has patients:* (needed for POST/DELETE routes)
  let tokenAWrite;
  let tokenBWrite;

  // Patients seeded per test
  let patientA;
  let patientB;

  beforeAll(async () => {
    app = await buildApp();
    db  = app.db;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(async () => {
    // ── Cleanup (FK-aware order) ──────────────────────────────────────────────
    // patient_notes → patients → users → clinics
    const tx11PatientIds = await db('patients')
      .where('first_name', 'like', 'TX11Notes%')
      .pluck('id');

    if (tx11PatientIds.length > 0) {
      await db('patient_notes').whereIn('patient_id', tx11PatientIds).del();
      await db('patients').whereIn('id', tx11PatientIds).del();
    }
    await db('users').where('email', 'like', 'tx11-notes-%@test.local').del();
    await db('clinics').where('slug', 'like', 'tx11-notes-%').del();

    // ── Create two isolated clinics ───────────────────────────────────────────
    [clinicA] = await db('clinics')
      .insert({ name: 'TX11 Notes Clinic A', slug: 'tx11-notes-a' })
      .returning('*');
    [clinicB] = await db('clinics')
      .insert({ name: 'TX11 Notes Clinic B', slug: 'tx11-notes-b' })
      .returning('*');

    // TX-03: Insert subscriptions so attachClinicContext passes the subscription check
    await db('subscriptions').insert([
      { clinic_id: clinicA.id, plan: 'professional', status: 'active', trial_ends_at: null },
      { clinic_id: clinicB.id, plan: 'professional', status: 'active', trial_ends_at: null },
    ]);

    const password_hash = await bcrypt.hash('password123', 12);

    // One DENTIST per clinic for read-only routes (patients:read)
    // One RECEPTIONIST per clinic for write routes (patients:*)
    [userA] = await db('users')
      .insert({
        username:  'tx11-notes-dentist-a',
        email:     'tx11-notes-dentist-a@test.local',
        password_hash,
        role:      'DENTIST',
        clinic_id: clinicA.id,
        is_active: true,
      })
      .returning('*');

    [userB] = await db('users')
      .insert({
        username:  'tx11-notes-dentist-b',
        email:     'tx11-notes-dentist-b@test.local',
        password_hash,
        role:      'DENTIST',
        clinic_id: clinicB.id,
        is_active: true,
      })
      .returning('*');

    await db('users').insert({
      username:  'tx11-notes-recept-a',
      email:     'tx11-notes-recept-a@test.local',
      password_hash,
      role:      'RECEPTIONIST',
      clinic_id: clinicA.id,
      is_active: true,
    });

    await db('users').insert({
      username:  'tx11-notes-recept-b',
      email:     'tx11-notes-recept-b@test.local',
      password_hash,
      role:      'RECEPTIONIST',
      clinic_id: clinicB.id,
      is_active: true,
    });

    // ── Login to get real JWTs ────────────────────────────────────────────────
    const loginA = await app.inject({
      method:  'POST',
      url:     '/api/v1/auth/login',
      payload: { email: 'tx11-notes-dentist-a@test.local', password: 'password123' },
    });
    tokenA = JSON.parse(loginA.body).data.accessToken;

    const loginB = await app.inject({
      method:  'POST',
      url:     '/api/v1/auth/login',
      payload: { email: 'tx11-notes-dentist-b@test.local', password: 'password123' },
    });
    tokenB = JSON.parse(loginB.body).data.accessToken;

    const loginAWrite = await app.inject({
      method:  'POST',
      url:     '/api/v1/auth/login',
      payload: { email: 'tx11-notes-recept-a@test.local', password: 'password123' },
    });
    tokenAWrite = JSON.parse(loginAWrite.body).data.accessToken;

    const loginBWrite = await app.inject({
      method:  'POST',
      url:     '/api/v1/auth/login',
      payload: { email: 'tx11-notes-recept-b@test.local', password: 'password123' },
    });
    tokenBWrite = JSON.parse(loginBWrite.body).data.accessToken;

    // ── Seed one patient per clinic directly in DB ────────────────────────────
    [patientA] = await db('patients')
      .insert({
        clinic_id:     clinicA.id,
        first_name:    'TX11NotesPatient',
        last_name:     'ClinicA',
        date_of_birth: '1990-01-01',
        gender:        'male',
        national_id:   'TX11NOTES-A-001',
        phone:         '+10000011001',
      })
      .returning('*');

    [patientB] = await db('patients')
      .insert({
        clinic_id:     clinicB.id,
        first_name:    'TX11NotesPatient',
        last_name:     'ClinicB',
        date_of_birth: '1991-02-02',
        gender:        'female',
        national_id:   'TX11NOTES-B-001',
        phone:         '+10000011002',
      })
      .returning('*');
  });

  // ── Helper: seed a note directly via DB ─────────────────────────────────────
  async function seedNote(clinicId, patientId, overrides = {}) {
    const [row] = await db('patient_notes')
      .insert({
        clinic_id:   clinicId,
        patient_id:  patientId,
        type:        'note',
        title:       'TX11 Test Note',
        description: 'Isolation test note',
        doctor:      'Dr. Test',
        date:        '2026-09-01',
        status:      'completed',
        ...overrides,
      })
      .returning('*');
    return row;
  }

  // ── Valid note payload for POST ──────────────────────────────────────────────
  const validNotePayload = {
    type:        'note',
    title:       'TX11 Created Note',
    description: 'Isolation create test',
    doctor:      'Dr. TX11',
    date:        '2026-09-01',
    status:      'completed',
  };

  // ══════════════════════════════════════════════════════════════════════════
  // GET /:patientId/notes — list notes
  // ══════════════════════════════════════════════════════════════════════════

  describe('GET /api/v1/patients/:patientId/notes (List)', () => {
    it('should return notes for a patient in the SAME clinic', async () => {
      const noteA = await seedNote(clinicA.id, patientA.id);

      const res = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientA.id}/notes`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.map((n) => n.id);
      expect(ids).toContain(noteA.id);
    });

    it('should return ONLY Clinic A notes when Clinic A requests its own patient', async () => {
      const noteA = await seedNote(clinicA.id, patientA.id);
      const noteB = await seedNote(clinicB.id, patientB.id);

      const res = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientA.id}/notes`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.map((n) => n.id);
      expect(ids).toContain(noteA.id);
      expect(ids).not.toContain(noteB.id);
    });

    it('🔒 ISOLATION TEST: Clinic B cannot list notes for Clinic A patient via patient_id', async () => {
      await seedNote(clinicA.id, patientA.id);

      const res = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientA.id}/notes`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      // _assertPatientBelongsToClinic fires — patient not found for Clinic B
      expect(res.statusCode).toBe(404);
    });

    it('🔒 ISOLATION TEST: Clinic A cannot list notes for Clinic B patient via patient_id', async () => {
      await seedNote(clinicB.id, patientB.id);

      const res = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientB.id}/notes`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // POST /:patientId/notes — create note
  // ══════════════════════════════════════════════════════════════════════════

  describe('POST /api/v1/patients/:patientId/notes (Create)', () => {
    it('should create a note for a patient in the SAME clinic', async () => {
      const res = await app.inject({
        method:  'POST',
        url:     `/api/v1/patients/${patientA.id}/notes`,
        headers: { Authorization: `Bearer ${tokenAWrite}` },
        payload: validNotePayload,
      });
      expect(res.statusCode).toBe(201);
      const created = JSON.parse(res.body).data;
      expect(created.patientId).toBe(patientA.id);
    });

    it('should stamp the created note with the requesting clinic id', async () => {
      const res = await app.inject({
        method:  'POST',
        url:     `/api/v1/patients/${patientA.id}/notes`,
        headers: { Authorization: `Bearer ${tokenAWrite}` },
        payload: validNotePayload,
      });
      expect(res.statusCode).toBe(201);
      const created = JSON.parse(res.body).data;

      // Verify clinic_id in DB (the API response omits clinic_id)
      const row = await db('patient_notes').where({ id: created.id }).first();
      expect(row).toBeDefined();
      expect(row.clinic_id).toBe(clinicA.id);
      expect(row.clinic_id).not.toBe(clinicB.id);
    });

    it('🔒 ISOLATION TEST: Clinic B cannot create a note for Clinic A patient', async () => {
      const res = await app.inject({
        method:  'POST',
        url:     `/api/v1/patients/${patientA.id}/notes`,
        headers: { Authorization: `Bearer ${tokenBWrite}` },
        payload: validNotePayload,
      });
      // _assertPatientBelongsToClinic fires — patient not found for Clinic B
      expect(res.statusCode).toBe(404);

      // Verify no note was created for this patient by Clinic B
      const rows = await db('patient_notes')
        .where({ patient_id: patientA.id, clinic_id: clinicB.id })
        .select('id');
      expect(rows.length).toBe(0);
    });

    it('🔒 ISOLATION TEST: cannot forge clinic_id via request body — note always stamped with caller clinic', async () => {
      const res = await app.inject({
        method:  'POST',
        url:     `/api/v1/patients/${patientA.id}/notes`,
        headers: { Authorization: `Bearer ${tokenAWrite}` },
        // Attempt to inject a different clinic_id via payload
        payload: { ...validNotePayload, clinic_id: clinicB.id },
      });
      expect(res.statusCode).toBe(201);
      const created = JSON.parse(res.body).data;

      const row = await db('patient_notes').where({ id: created.id }).first();
      expect(row.clinic_id).toBe(clinicA.id);   // must always be caller's clinic
      expect(row.clinic_id).not.toBe(clinicB.id);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // DELETE /:patientId/notes/:noteId — delete note
  // ══════════════════════════════════════════════════════════════════════════

  describe('DELETE /api/v1/patients/:patientId/notes/:noteId (Delete)', () => {
    it('should delete a note for a patient in the SAME clinic', async () => {
      const note = await seedNote(clinicA.id, patientA.id);

      const res = await app.inject({
        method:  'DELETE',
        url:     `/api/v1/patients/${patientA.id}/notes/${note.id}`,
        headers: { Authorization: `Bearer ${tokenAWrite}` },
      });
      expect(res.statusCode).toBe(204);

      const row = await db('patient_notes').where({ id: note.id }).first();
      expect(row).toBeUndefined();
    });

    it('🔒 ISOLATION TEST: Clinic B cannot delete a Clinic A note by patient_id', async () => {
      const noteA = await seedNote(clinicA.id, patientA.id);

      const res = await app.inject({
        method:  'DELETE',
        url:     `/api/v1/patients/${patientA.id}/notes/${noteA.id}`,
        headers: { Authorization: `Bearer ${tokenBWrite}` },
      });
      // _assertPatientBelongsToClinic fires — patient not found for Clinic B
      expect(res.statusCode).toBe(404);

      // Note must still exist
      const row = await db('patient_notes').where({ id: noteA.id }).first();
      expect(row).toBeDefined();
    });

    it('🔒 ISOLATION TEST: Clinic B cannot delete a Clinic A note even with correct patient_id and note_id', async () => {
      // Seed a Clinic B patient so the patient guard passes for tokenBWrite,
      // but use a Clinic A note id — repo.findById is clinic-scoped, so it returns undefined
      const noteA = await seedNote(clinicA.id, patientA.id);

      const res = await app.inject({
        method:  'DELETE',
        url:     `/api/v1/patients/${patientB.id}/notes/${noteA.id}`,
        headers: { Authorization: `Bearer ${tokenBWrite}` },
      });
      // findById returns undefined for the cross-clinic note_id → NotFoundError → 404
      expect(res.statusCode).toBe(404);

      // Note must still exist in Clinic A
      const row = await db('patient_notes').where({ id: noteA.id }).first();
      expect(row).toBeDefined();
      expect(row.clinic_id).toBe(clinicA.id);
    });

    it('🔒 ISOLATION TEST: Clinic A cannot delete Clinic B note by note_id', async () => {
      const noteB = await seedNote(clinicB.id, patientB.id);

      const res = await app.inject({
        method:  'DELETE',
        url:     `/api/v1/patients/${patientB.id}/notes/${noteB.id}`,
        headers: { Authorization: `Bearer ${tokenAWrite}` },
      });
      // _assertPatientBelongsToClinic fires first — Clinic B patient not found for Clinic A
      expect(res.statusCode).toBe(404);

      // Note must still exist
      const row = await db('patient_notes').where({ id: noteB.id }).first();
      expect(row).toBeDefined();
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Data integrity: each clinic only sees its own data
  // ══════════════════════════════════════════════════════════════════════════

  describe('Data integrity — cross-clinic data never leaks', () => {
    it('listing notes returns empty array for own patient with no notes (not other clinic notes)', async () => {
      // Seed notes only for Clinic B patient
      await seedNote(clinicB.id, patientB.id);
      await seedNote(clinicB.id, patientB.id);

      // Clinic A requests its own patient — should get empty array, not Clinic B's notes
      const res = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientA.id}/notes`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).data).toEqual([]);
    });

    it('each clinic independently sees only its own patient notes', async () => {
      const noteA1 = await seedNote(clinicA.id, patientA.id, { title: 'Note A1' });
      const noteA2 = await seedNote(clinicA.id, patientA.id, { title: 'Note A2' });
      const noteB1 = await seedNote(clinicB.id, patientB.id, { title: 'Note B1' });

      const resA = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientA.id}/notes`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(resA.statusCode).toBe(200);
      const idsA = JSON.parse(resA.body).data.map((n) => n.id);
      expect(idsA).toContain(noteA1.id);
      expect(idsA).toContain(noteA2.id);
      expect(idsA).not.toContain(noteB1.id);

      const resB = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientB.id}/notes`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(resB.statusCode).toBe(200);
      const idsB = JSON.parse(resB.body).data.map((n) => n.id);
      expect(idsB).toContain(noteB1.id);
      expect(idsB).not.toContain(noteA1.id);
      expect(idsB).not.toContain(noteA2.id);
    });
  });
});
