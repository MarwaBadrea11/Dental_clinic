/**
 * TX-12: Clinic Isolation Tests for Attachments / medical_images Module
 *
 * Proves that medical images are scoped to the requesting clinic:
 *   - A user from Clinic B cannot list, download, or delete attachments
 *     that belong to a patient in Clinic A, even if they know the patient UUID.
 *   - Attachments created via the service are stamped with the requesting
 *     clinic's id — never another clinic's.
 *   - Cross-clinic access by patient_id returns 404 (patient guard fires first).
 *   - Cross-clinic access by attachment_id also returns 404 (clinic-scoped
 *     findById).
 *
 * Attack vectors covered:
 *   medical_images was gated only by patient_id (a UUID). Without clinic
 *   isolation a caller from Clinic B can list/delete images for a Clinic A
 *   patient by supplying a valid patient UUID that belongs to Clinic A, or
 *   download any image by guessing the attachment UUID.
 *
 * Upload testing note:
 *   The upload endpoint is multipart/form-data and requires a real file stream.
 *   The clinic-stamp behaviour of create() is verified directly at the
 *   repository level (defensive strip test) rather than through the HTTP
 *   multipart layer. All other isolation guarantees are verified via HTTP.
 *
 * Pattern: identical to TX-11 (notes.isolation.test.js) and TX-09
 * (odontogram.isolation.test.js) — real clinics, real JWT login, real HTTP.
 *
 * Role used: DENTIST — confirmed to have both attachments:read and
 * attachments:* in ROLE_PERMISSIONS (authorize.js), so a single DENTIST
 * token per clinic covers all routes.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../../app.js';
import bcrypt from 'bcrypt';
import { AttachmentsRepository } from './attachments.repository.js';

describe('TX-12: Clinic Isolation — Attachments / medical_images Module', () => {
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
    db  = app.db;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(async () => {
    // ── Cleanup (FK-aware order) ──────────────────────────────────────────────
    // medical_images → patients → users → clinics
    const tx12PatientIds = await db('patients')
      .where('first_name', 'like', 'TX12Attach%')
      .pluck('id');

    if (tx12PatientIds.length > 0) {
      await db('medical_images').whereIn('patient_id', tx12PatientIds).del();
      await db('patients').whereIn('id', tx12PatientIds).del();
    }
    await db('users').where('email', 'like', 'tx12-attach-%@test.local').del();
    await db('clinics').where('slug', 'like', 'tx12-attach-%').del();

    // ── Create two isolated clinics ───────────────────────────────────────────
    [clinicA] = await db('clinics')
      .insert({ name: 'TX12 Attach Clinic A', slug: 'tx12-attach-a' })
      .returning('*');
    [clinicB] = await db('clinics')
      .insert({ name: 'TX12 Attach Clinic B', slug: 'tx12-attach-b' })
      .returning('*');

    // TX-03: Insert subscriptions so attachClinicContext passes the subscription check
    await db('subscriptions').insert([
      { clinic_id: clinicA.id, plan: 'professional', status: 'active', trial_ends_at: null },
      { clinic_id: clinicB.id, plan: 'professional', status: 'active', trial_ends_at: null },
    ]);

    const password_hash = await bcrypt.hash('password123', 12);

    // DENTIST has both attachments:read and attachments:* — one token per clinic covers all routes
    await db('users').insert({
      username:  'tx12-attach-dentist-a',
      email:     'tx12-attach-dentist-a@test.local',
      password_hash,
      role:      'DENTIST',
      clinic_id: clinicA.id,
      is_active: true,
    });
    await db('users').insert({
      username:  'tx12-attach-dentist-b',
      email:     'tx12-attach-dentist-b@test.local',
      password_hash,
      role:      'DENTIST',
      clinic_id: clinicB.id,
      is_active: true,
    });

    // ── Login to get real JWTs ────────────────────────────────────────────────
    const loginA = await app.inject({
      method:  'POST',
      url:     '/api/v1/auth/login',
      payload: { email: 'tx12-attach-dentist-a@test.local', password: 'password123' },
    });
    tokenA = JSON.parse(loginA.body).data.accessToken;

    const loginB = await app.inject({
      method:  'POST',
      url:     '/api/v1/auth/login',
      payload: { email: 'tx12-attach-dentist-b@test.local', password: 'password123' },
    });
    tokenB = JSON.parse(loginB.body).data.accessToken;

    // ── Seed one patient per clinic directly in DB ────────────────────────────
    [patientA] = await db('patients')
      .insert({
        clinic_id:     clinicA.id,
        first_name:    'TX12AttachPatient',
        last_name:     'ClinicA',
        date_of_birth: '1990-01-01',
        gender:        'male',
        national_id:   'TX12ATTACH-A-001',
        phone:         '+10000012001',
      })
      .returning('*');

    [patientB] = await db('patients')
      .insert({
        clinic_id:     clinicB.id,
        first_name:    'TX12AttachPatient',
        last_name:     'ClinicB',
        date_of_birth: '1991-02-02',
        gender:        'female',
        national_id:   'TX12ATTACH-B-001',
        phone:         '+10000012002',
      })
      .returning('*');
  });

  // ── Helper: seed a medical_image record directly via DB ──────────────────────
  async function seedAttachment(clinicId, patientId, overrides = {}) {
    const [row] = await db('medical_images')
      .insert({
        clinic_id:   clinicId,
        patient_id:  patientId,
        type:        'PHOTO',
        file_name:   'tx12-test.jpg',
        storage_key: `tx12-test-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`,
        mime_type:   'image/jpeg',
        ...overrides,
      })
      .returning('*');
    return row;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // GET /:id/attachments — list attachments
  // ══════════════════════════════════════════════════════════════════════════

  describe('GET /api/v1/patients/:id/attachments (List)', () => {
    it('should return attachments for a patient in the SAME clinic', async () => {
      const attachA = await seedAttachment(clinicA.id, patientA.id);

      const res = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientA.id}/attachments`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.map((r) => r.id);
      expect(ids).toContain(attachA.id);
    });

    it('should return ONLY Clinic A attachments when Clinic A requests its own patient', async () => {
      const attachA = await seedAttachment(clinicA.id, patientA.id);
      const attachB = await seedAttachment(clinicB.id, patientB.id);

      const res = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientA.id}/attachments`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.map((r) => r.id);
      expect(ids).toContain(attachA.id);
      expect(ids).not.toContain(attachB.id);
    });

    it('🔒 ISOLATION TEST: Clinic B cannot list attachments for Clinic A patient via patient_id', async () => {
      await seedAttachment(clinicA.id, patientA.id);

      const res = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientA.id}/attachments`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      // _assertPatientBelongsToClinic fires — patient not found for Clinic B
      expect(res.statusCode).toBe(404);
    });

    it('🔒 ISOLATION TEST: Clinic A cannot list attachments for Clinic B patient via patient_id', async () => {
      await seedAttachment(clinicB.id, patientB.id);

      const res = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientB.id}/attachments`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // GET /:id/attachments/:attachmentId/download — download attachment
  // ══════════════════════════════════════════════════════════════════════════

  describe('GET /api/v1/patients/:id/attachments/:attachmentId/download (Download)', () => {
    it('🔒 ISOLATION TEST: Clinic B cannot download Clinic A attachment by attachment_id', async () => {
      const attachA = await seedAttachment(clinicA.id, patientA.id);

      const res = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientA.id}/attachments/${attachA.id}/download`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      // attachClinicContext scopes the repo — attachment not found for Clinic B
      expect(res.statusCode).toBe(404);
    });

    it('🔒 ISOLATION TEST: Clinic B using own patient_id still cannot access Clinic A attachment_id', async () => {
      // Clinic B has a valid patient (passes any patient-level check),
      // but the attachment belongs to Clinic A — repo.findById is clinic-scoped
      const attachA = await seedAttachment(clinicA.id, patientA.id);

      const res = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientB.id}/attachments/${attachA.id}/download`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      // findById is clinic-scoped → returns undefined → 404
      expect(res.statusCode).toBe(404);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // DELETE /:id/attachments/:attachmentId — delete attachment
  // ══════════════════════════════════════════════════════════════════════════

  describe('DELETE /api/v1/patients/:id/attachments/:attachmentId (Delete)', () => {
    it('should delete an attachment for a patient in the SAME clinic', async () => {
      const attach = await seedAttachment(clinicA.id, patientA.id);

      const res = await app.inject({
        method:  'DELETE',
        url:     `/api/v1/patients/${patientA.id}/attachments/${attach.id}`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(204);

      const row = await db('medical_images').where({ id: attach.id }).first();
      expect(row).toBeUndefined();
    });

    it('🔒 ISOLATION TEST: Clinic B cannot delete a Clinic A attachment via patient_id', async () => {
      const attachA = await seedAttachment(clinicA.id, patientA.id);

      const res = await app.inject({
        method:  'DELETE',
        url:     `/api/v1/patients/${patientA.id}/attachments/${attachA.id}`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      // _assertPatientBelongsToClinic fires — patient not found for Clinic B
      expect(res.statusCode).toBe(404);

      // Attachment must still exist
      const row = await db('medical_images').where({ id: attachA.id }).first();
      expect(row).toBeDefined();
    });

    it('🔒 ISOLATION TEST: Clinic B cannot delete a Clinic A attachment even with own patient_id', async () => {
      // Clinic B uses its own valid patient (passes patient guard) but a Clinic A attachment_id
      const attachA = await seedAttachment(clinicA.id, patientA.id);

      const res = await app.inject({
        method:  'DELETE',
        url:     `/api/v1/patients/${patientB.id}/attachments/${attachA.id}`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      // service.delete calls repo.findById which is clinic-scoped → undefined → NotFoundError → 404
      expect(res.statusCode).toBe(404);

      // Attachment must still exist in Clinic A
      const row = await db('medical_images').where({ id: attachA.id }).first();
      expect(row).toBeDefined();
      expect(row.clinic_id).toBe(clinicA.id);
    });

    it('🔒 ISOLATION TEST: Clinic A cannot delete Clinic B attachment by attachment_id', async () => {
      const attachB = await seedAttachment(clinicB.id, patientB.id);

      const res = await app.inject({
        method:  'DELETE',
        url:     `/api/v1/patients/${patientB.id}/attachments/${attachB.id}`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      // _assertPatientBelongsToClinic fires — Clinic B patient not found for Clinic A
      expect(res.statusCode).toBe(404);

      const row = await db('medical_images').where({ id: attachB.id }).first();
      expect(row).toBeDefined();
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Repository create() — defensive clinic_id stamp
  // ══════════════════════════════════════════════════════════════════════════

  describe('Repository create() — defensive clinic_id strip and stamp', () => {
    it('🔒 ISOLATION TEST: clinic_id supplied to create() is always overridden by this.clinicId', async () => {
      // Directly call repo.create() with a deliberately wrong clinic_id
      // to prove the strip-and-stamp pattern works at the data layer
      const repoA = new AttachmentsRepository(db, clinicA.id);
      const storageKey = `tx12-repo-test-${Date.now()}.jpg`;

      const row = await repoA.create({
        patient_id:  patientA.id,
        clinic_id:   clinicB.id,   // ← attempt to forge Clinic B ownership
        type:        'PHOTO',
        file_name:   'forge-test.jpg',
        storage_key: storageKey,
        mime_type:   'image/jpeg',
      });

      expect(row.clinic_id).toBe(clinicA.id);    // stamped from this.clinicId
      expect(row.clinic_id).not.toBe(clinicB.id); // forged value was stripped

      // Cleanup
      await db('medical_images').where({ id: row.id }).del();
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Data integrity — cross-clinic data never leaks
  // ══════════════════════════════════════════════════════════════════════════

  describe('Data integrity — cross-clinic data never leaks', () => {
    it('listing attachments returns empty array for own patient with no attachments (not other clinic images)', async () => {
      // Seed attachments only for Clinic B patient
      await seedAttachment(clinicB.id, patientB.id);
      await seedAttachment(clinicB.id, patientB.id);

      // Clinic A requests its own patient — should get empty array, not Clinic B's images
      const res = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientA.id}/attachments`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).data).toEqual([]);
    });

    it('each clinic independently sees only its own patient attachments', async () => {
      const attachA1 = await seedAttachment(clinicA.id, patientA.id, { file_name: 'a1.jpg' });
      const attachA2 = await seedAttachment(clinicA.id, patientA.id, { file_name: 'a2.jpg' });
      const attachB1 = await seedAttachment(clinicB.id, patientB.id, { file_name: 'b1.jpg' });

      const resA = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientA.id}/attachments`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(resA.statusCode).toBe(200);
      const idsA = JSON.parse(resA.body).data.map((r) => r.id);
      expect(idsA).toContain(attachA1.id);
      expect(idsA).toContain(attachA2.id);
      expect(idsA).not.toContain(attachB1.id);

      const resB = await app.inject({
        method:  'GET',
        url:     `/api/v1/patients/${patientB.id}/attachments`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(resB.statusCode).toBe(200);
      const idsB = JSON.parse(resB.body).data.map((r) => r.id);
      expect(idsB).toContain(attachB1.id);
      expect(idsB).not.toContain(attachA1.id);
      expect(idsB).not.toContain(attachA2.id);
    });

    it('clinic_id column is NOT NULL on all seeded rows', async () => {
      await seedAttachment(clinicA.id, patientA.id);
      await seedAttachment(clinicB.id, patientB.id);

      const [result] = await db('medical_images')
        .whereIn('patient_id', [patientA.id, patientB.id])
        .whereNull('clinic_id')
        .count('* as c');

      expect(Number(result.c)).toBe(0);
    });
  });
});
