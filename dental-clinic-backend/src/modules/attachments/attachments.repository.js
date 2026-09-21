/**
 * AttachmentsRepository
 *
 * All SQL for the medical_images table lives here.
 * Every method works in terms of snake_case columns and returns raw DB rows —
 * formatting is the service's responsibility.
 *
 * TX-12: Every query is scoped to this.clinicId. The constructor now requires
 * a clinicId parameter — callers must source it from request.clinicId (set by
 * attachClinicContext middleware).
 */
export class AttachmentsRepository {
  /**
   * @param {import('knex').Knex} db
   * @param {string} clinicId  — TX-12: required for clinic isolation
   */
  constructor(db, clinicId) {
    this.db = db;
    this.clinicId = clinicId;
  }

  /**
   * List all attachments for a patient within this clinic, newest first.
   * TX-12: scoped to clinic_id so cross-clinic patient UUIDs return [].
   *
   * @param {string} patientId
   */
  findByPatientId(patientId) {
    // TX-12: scope to clinic_id — cross-clinic patient_id returns []
    return this.db('medical_images')
      .where({ patient_id: patientId, clinic_id: this.clinicId })
      .orderBy('created_at', 'desc');
  }

  /**
   * Insert a new medical image row, always stamping clinic_id from this.clinicId.
   * TX-12: strip any caller-supplied clinic_id and stamp from this.clinicId
   * to prevent a caller from forging a different clinic's ownership.
   *
   * @param {object} data
   */
  async create(data) {
    // TX-12: inject clinic_id, strip it from data to prevent caller override
    const { clinic_id: _ignored, ...rest } = data;
    const [row] = await this.db('medical_images')
      .insert({ ...rest, clinic_id: this.clinicId })
      .returning('*');
    return row;
  }

  /**
   * Find a single attachment by id, scoped to this clinic.
   * TX-12: returns undefined if the record belongs to a different clinic.
   *
   * @param {string} id
   */
  findById(id) {
    // TX-12: scope to clinic_id so cross-clinic ID lookup returns undefined
    return this.db('medical_images')
      .where({ id, clinic_id: this.clinicId })
      .first();
  }

  /**
   * Delete an attachment by id, scoped to this clinic.
   * TX-12: returns 0 (no rows deleted) if the record belongs to a different clinic.
   *
   * @param {string} id
   */
  async deleteById(id) {
    // TX-12: scope to clinic_id so cross-clinic deletes return 0
    await this.db('medical_images')
      .where({ id, clinic_id: this.clinicId })
      .delete();
  }
}
