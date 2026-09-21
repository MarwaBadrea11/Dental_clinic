import { AppError, NotFoundError } from '../../utils/errors.js';

export class NotesService {
  /**
   * @param {import('./notes.repository.js').NotesRepository} repo
   * @param {import('knex').Knex} db       — TX-11: needed for patient ownership check
   * @param {string}             clinicId  — TX-11: used to validate patient belongs here
   */
  constructor(repo, db, clinicId) {
    this.repo = repo;
    this.db = db;
    this.clinicId = clinicId;
  }

  // ── Private guard ──────────────────────────────────────────────────────────

  /**
   * TX-11: Verify the patient belongs to this clinic before operating on their notes.
   * Prevents cross-clinic data access via a guessed/enumerated patient UUID.
   *
   * @param {string} patientId
   * @throws {NotFoundError} if patient does not exist in this clinic
   */
  async _assertPatientBelongsToClinic(patientId) {
    const patient = await this.db('patients')
      .where({ id: patientId, clinic_id: this.clinicId })
      .first('id');

    if (!patient) {
      throw new NotFoundError('Patient not found');
    }
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Return all notes for a patient.
   * TX-11: validates patient belongs to this clinic before querying.
   *
   * @param {string} patientId
   */
  async listByPatient(patientId) {
    // TX-11: guard patient ownership — returns 404 for cross-clinic patients
    await this._assertPatientBelongsToClinic(patientId);
    const rows = await this.repo.findByPatient(patientId);
    return rows.map((r) => this.#format(r));
  }

  /**
   * Create a new note for a patient.
   * TX-11: validates patient belongs to this clinic; clinic_id is stamped by
   * the repository — never trusted from the caller payload.
   *
   * @param {string} patientId
   * @param {object} payload
   * @param {string|null} createdBy  - user id from JWT
   */
  async create(patientId, payload, createdBy = null) {
    // TX-11: guard patient ownership before creating any note
    await this._assertPatientBelongsToClinic(patientId);

    const row = await this.repo.create({
      patient_id:  patientId,
      type:        payload.type        ?? 'note',
      title:       payload.title,
      description: payload.description,
      doctor:      payload.doctor,
      date:        payload.date,
      status:      payload.status      ?? 'completed',
      cost:        payload.cost        ?? null,
      created_by:  createdBy,
    });
    return this.#format(row);
  }

  /**
   * Delete a note, verifying it belongs to the given patient AND this clinic.
   * TX-11: findById is already clinic-scoped; a missing result means either
   * the note doesn't exist or it belongs to a different clinic — both return 404.
   *
   * @param {string} patientId
   * @param {string} noteId
   */
  async delete(patientId, noteId) {
    // TX-11: guard patient ownership before looking up/deleting note
    await this._assertPatientBelongsToClinic(patientId);

    // findById is clinic-scoped — returns undefined for cross-clinic IDs
    const note = await this.repo.findById(noteId);
    if (!note) throw new NotFoundError('Note not found');
    if (note.patient_id !== patientId) throw new AppError(403, 'Note does not belong to this patient');
    await this.repo.delete(noteId);
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  /** Map DB row → API shape (camelCase, matching MedicalHistoryEntry on the frontend) */
  #format(row) {
    return {
      id:          row.id,
      patientId:   row.patient_id,
      type:        row.type,
      title:       row.title,
      description: row.description,
      doctor:      row.doctor,
      date:        row.date instanceof Date
                     ? row.date.toISOString().split('T')[0]
                     : String(row.date).split('T')[0],
      status:      row.status,
      cost:        row.cost !== null && row.cost !== undefined ? Number(row.cost) : undefined,
      createdAt:   row.created_at,
    };
  }
}
