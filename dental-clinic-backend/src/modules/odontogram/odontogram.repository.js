export class OdontogramRepository {
  /**
   * @param {import('knex').Knex} db
   * @param {string} clinicId  — TX-09: required for clinic isolation
   */
  constructor(db, clinicId) {
    this.db = db;
    this.clinicId = clinicId;
  }

  findByPatient(patient_id) {
    // TX-09: scope to clinic so cross-clinic patient_id lookups return undefined
    return this.db('odontogram')
      .where({ patient_id, clinic_id: this.clinicId })
      .first();
  }

  async upsert(patient_id, teeth, userId) {
    const existing = await this.findByPatient(patient_id);

    if (existing) {
      const [row] = await this.db('odontogram')
        .where({ patient_id, clinic_id: this.clinicId })
        .update({ teeth: JSON.stringify(teeth), last_updated_by: userId, updated_at: new Date() })
        .returning('*');
      return row;
    }

    const [row] = await this.db('odontogram')
      .insert({
        patient_id,
        clinic_id: this.clinicId,   // TX-09: stamp new rows with clinic_id
        teeth: JSON.stringify(teeth),
        last_updated_by: userId,
      })
      .returning('*');
    return row;
  }

  async appendHistory({ patient_id, tooth_number, previous_state, new_state, changed_by, treatment_plan_id }) {
    const [row] = await this.db('odontogram_history')
      .insert({
        patient_id,
        clinic_id: this.clinicId,   // TX-09: stamp history rows with clinic_id
        tooth_number,
        previous_state: JSON.stringify(previous_state),
        new_state: JSON.stringify(new_state),
        changed_by,
        treatment_plan_id: treatment_plan_id ?? null,
      })
      .returning('*');
    return row;
  }

  getHistory(patient_id, tooth_number) {
    // TX-09: scope to clinic so cross-clinic patient_id cannot enumerate history
    const q = this.db('odontogram_history')
      .where({ patient_id, clinic_id: this.clinicId })
      .orderBy('created_at', 'desc');

    if (tooth_number) q.where({ tooth_number });

    return q;
  }
}
