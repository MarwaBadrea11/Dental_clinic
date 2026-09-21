/**
 * NotesRepository
 *
 * All SQL for the patient_notes table lives here.
 * Every method works in terms of snake_case columns and returns raw DB rows —
 * formatting to camelCase is the service's responsibility.
 *
 * TX-11: Every query is scoped to this.clinicId. The constructor now requires
 * a clinicId parameter — callers must source it from request.clinicId (set by
 * attachClinicContext middleware).
 */
export class NotesRepository {
  /**
   * @param {import('knex').Knex} db
   * @param {string} clinicId  — TX-11: required for clinic isolation
   */
  constructor(db, clinicId) {
    this.db = db;
    this.clinicId = clinicId;
  }

  /**
   * List all notes for a patient within this clinic, newest first.
   * TX-11: scoped to clinic_id so cross-clinic patient UUIDs return empty.
   *
   * @param {string} patientId
   */
  async findByPatient(patientId) {
    // TX-11: scope to clinic_id — cross-clinic patient_id returns []
    return this.db('patient_notes')
      .where({ patient_id: patientId, clinic_id: this.clinicId })
      .orderBy('date', 'desc')
      .orderBy('created_at', 'desc')
      .select('*');
  }

  /**
   * Create a new note, always stamping clinic_id from this.clinicId.
   * TX-11: strip any caller-supplied clinic_id and stamp from this.clinicId
   * to prevent a caller from forging a different clinic's ownership.
   *
   * @param {object} data
   */
  async create(data) {
    // TX-11: inject clinic_id, strip it from data to prevent caller override
    const { clinic_id: _ignored, ...rest } = data;
    const [row] = await this.db('patient_notes')
      .insert({ ...rest, clinic_id: this.clinicId })
      .returning('*');
    return row;
  }

  /**
   * Find a single note by id, scoped to this clinic.
   * TX-11: returns undefined if the note belongs to a different clinic.
   *
   * @param {string} id
   */
  async findById(id) {
    // TX-11: scope to clinic_id so cross-clinic ID lookup returns undefined
    return this.db('patient_notes')
      .where({ id, clinic_id: this.clinicId })
      .first();
  }

  /**
   * Delete a note by id, scoped to this clinic.
   * TX-11: returns 0 (no rows deleted) if the note belongs to a different clinic.
   *
   * @param {string} id
   */
  async delete(id) {
    // TX-11: scope to clinic_id so cross-clinic deletes return 0
    return this.db('patient_notes')
      .where({ id, clinic_id: this.clinicId })
      .delete();
  }
}
