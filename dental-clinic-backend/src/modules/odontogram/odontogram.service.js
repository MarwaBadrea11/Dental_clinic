import { AppError, NotFoundError } from '../../utils/errors.js';
import { VALID_FDI_TEETH } from './odontogram.schema.js';

/** Default state for a tooth not yet charted */
const DEFAULT_TOOTH = { status: 'HEALTHY', notes: null, surfaces: [] };

export class OdontogramService {
  /**
   * @param {import('./odontogram.repository.js').OdontogramRepository} repo
   * @param {import('knex').Knex} db       — TX-09: needed for patient ownership check
   * @param {string}             clinicId  — TX-09: used to validate patient belongs here
   */
  constructor(repo, db, clinicId) {
    this.repo = repo;
    this.db = db;
    this.clinicId = clinicId;
  }

  /**
   * TX-09: Verify the patient belongs to this clinic before operating on their chart.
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

  async getByPatient(patientId) {
    // TX-09: guard patient ownership — returns 404 for cross-clinic patients
    await this._assertPatientBelongsToClinic(patientId);

    const record = await this.repo.findByPatient(patientId);

    // Build full 32-tooth chart, filling missing teeth with defaults
    const teeth = {};
    for (const t of VALID_FDI_TEETH) {
      teeth[t] = record?.teeth?.[t] ?? { ...DEFAULT_TOOTH };
    }

    return { patient_id: patientId, teeth, updated_at: record?.updated_at ?? null };
  }

  async initChart(patientId, userId) {
    // TX-09: guard patient ownership before creating a chart
    await this._assertPatientBelongsToClinic(patientId);

    const existing = await this.repo.findByPatient(patientId);
    if (existing) return null; // already exists — signal to caller
    return this.repo.upsert(patientId, {}, userId); // returns the raw inserted row
  }

  async updateTooth(patientId, toothNumber, dto, userId) {
    // TX-09: guard patient ownership before mutating the chart
    await this._assertPatientBelongsToClinic(patientId);

    // Normalise: accept both number (14) and string ("14") from the route param
    const toothKey = String(toothNumber);

    if (!VALID_FDI_TEETH.includes(toothKey)) {
      throw new AppError(400, `Invalid tooth number '${toothKey}'. Use FDI notation (e.g. 11, 46).`, 'INVALID_TOOTH');
    }

    const record = await this.repo.findByPatient(patientId);
    const currentTeeth = record?.teeth ?? {};
    const previousState = currentTeeth[toothKey] ?? { ...DEFAULT_TOOTH };

    const newState = {
      status: dto.status,
      notes: dto.notes ?? null,
      surfaces: dto.surfaces ?? [],
    };

    // Write history before applying change
    await this.repo.appendHistory({
      patient_id: patientId,
      tooth_number: toothKey,
      previous_state: previousState,
      new_state: newState,
      changed_by: userId,
      treatment_plan_id: dto.treatment_plan_id ?? null,
    });

    const updatedTeeth = { ...currentTeeth, [toothKey]: newState };
    const odontogram = await this.repo.upsert(patientId, updatedTeeth, userId);

    return { tooth_number: toothKey, ...newState, updated_at: odontogram.updated_at };
  }

  async getHistory(patientId, toothNumber) {
    // TX-09: guard patient ownership before exposing history
    await this._assertPatientBelongsToClinic(patientId);
    return this.repo.getHistory(patientId, toothNumber);
  }
}
