/**
 * StaffRepository
 *
 * TX-08: All queries are clinic-isolated via this.clinicId.
 * The constructor requires clinicId — passed from request.clinicId
 * (set by attachClinicContext middleware from the JWT payload).
 *
 * Tables covered:
 *   - staff            (clinic_id added in TX-08 migration)
 *   - attendance_logs  (clinic_id added in TX-08 migration)
 *   - salary_records   (clinic_id added in TX-08 migration)
 *
 * Every query that reads or writes these tables filters by clinic_id at the
 * Knex level. Middleware alone is not enough — the filter must live here.
 */
export class StaffRepository {
  /**
   * @param {import('knex').Knex} db
   * @param {string} clinicId - required; sourced from request.clinicId (JWT)
   */
  constructor(db, clinicId) {
    this.db = db;
    this.clinicId = clinicId;
  }

  // ── Staff CRUD ─────────────────────────────────────────────────────────────

  findAll({ search, role, status, limit = 50, offset = 0 } = {}) {
    const q = this.db('staff')
      .where('clinic_id', this.clinicId)   // TX-08: clinic isolation
      .whereNull('deleted_at')
      .orderBy('created_at', 'desc');

    if (search) {
      q.where((b) =>
        b
          .whereILike('full_name', `%${search}%`)
          .orWhereILike('email', `%${search}%`)
          .orWhereILike('phone', `%${search}%`)
      );
    }

    if (role && role !== 'all') q.where('role', role);
    if (status && status !== 'all') q.where('status', status);

    return q.limit(limit).offset(offset);
  }

  async count({ search, role, status } = {}) {
    const q = this.db('staff')
      .where('clinic_id', this.clinicId)   // TX-08: clinic isolation
      .whereNull('deleted_at')
      .count('id as total');

    if (search) {
      q.where((b) =>
        b
          .whereILike('full_name', `%${search}%`)
          .orWhereILike('email', `%${search}%`)
          .orWhereILike('phone', `%${search}%`)
      );
    }
    if (role && role !== 'all') q.where('role', role);
    if (status && status !== 'all') q.where('status', status);

    const result = await q.first();
    return result;
  }

  findById(id) {
    return this.db('staff')
      .where({ id, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .whereNull('deleted_at')
      .first();
  }

  findByEmail(email) {
    // Scoped to clinic: the same email may belong to staff at a different clinic.
    return this.db('staff')
      .where({ email, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .whereNull('deleted_at')
      .first();
  }

  async create(data) {
    const [member] = await this.db('staff')
      .insert({ ...data, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .returning('*');
    return member;
  }

  async update(id, data) {
    const [member] = await this.db('staff')
      .where({ id, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .update(data)
      .returning('*');
    return member;
  }

  async softDelete(id) {
    const [member] = await this.db('staff')
      .where({ id, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .update({ deleted_at: new Date().toISOString(), status: 'inactive' })
      .returning('*');
    return member;
  }

  // ── Attendance ─────────────────────────────────────────────────────────────

  findAttendance({ staff_id, date, from_date, to_date, limit = 50, offset = 0 } = {}) {
    const q = this.db('attendance_logs')
      .where('attendance_logs.clinic_id', this.clinicId)  // TX-08: clinic isolation
      .join('staff', 'attendance_logs.staff_id', 'staff.id')
      .select('attendance_logs.*', 'staff.full_name', 'staff.role')
      .orderBy('attendance_logs.log_date', 'desc');

    if (staff_id) q.where('attendance_logs.staff_id', staff_id);
    if (date) q.where('attendance_logs.log_date', date);
    if (from_date) q.where('attendance_logs.log_date', '>=', from_date);
    if (to_date) q.where('attendance_logs.log_date', '<=', to_date);

    return q.limit(limit).offset(offset);
  }

  findAttendanceById(id) {
    return this.db('attendance_logs')
      .where({ id, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .first();
  }

  findAttendanceByStaffAndDate(staff_id, log_date) {
    return this.db('attendance_logs')
      .where({ staff_id, log_date, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .first();
  }

  async createAttendance(data) {
    // clinic_id is injected here — not trusted from the caller.
    // onConflict on (staff_id, log_date) merges — the unique constraint
    // is clinic-aware after TX-08 (same staff member can't have two logs
    // on the same date within the same clinic).
    const [log] = await this.db('attendance_logs')
      .insert({ ...data, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .onConflict(['staff_id', 'log_date'])
      .merge()
      .returning('*');
    return log;
  }

  async updateAttendance(id, data) {
    const [log] = await this.db('attendance_logs')
      .where({ id, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .update(data)
      .returning('*');
    return log;
  }

  async deleteAttendance(id) {
    await this.db('attendance_logs')
      .where({ id, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .delete();
  }

  // ── Salary Records ─────────────────────────────────────────────────────────

  findSalaryRecords({ staff_id, month, year, limit = 50, offset = 0 } = {}) {
    const q = this.db('salary_records')
      .where('salary_records.clinic_id', this.clinicId)  // TX-08: clinic isolation
      .join('staff', 'salary_records.staff_id', 'staff.id')
      .select('salary_records.*', 'staff.full_name', 'staff.role')
      .orderBy('salary_records.year', 'desc')
      .orderBy('salary_records.month', 'desc');

    if (staff_id) q.where('salary_records.staff_id', staff_id);
    if (month) q.where('salary_records.month', month);
    if (year) q.where('salary_records.year', year);

    return q.limit(limit).offset(offset);
  }

  findSalaryRecordById(id) {
    return this.db('salary_records')
      .where({ id, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .first();
  }

  findSalaryByStaffMonthYear(staff_id, month, year) {
    return this.db('salary_records')
      .where({ staff_id, month, year, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .first();
  }

  async createSalaryRecord(data) {
    const [record] = await this.db('salary_records')
      .insert({ ...data, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .returning('*');
    return record;
  }

  async updateSalaryRecord(id, data) {
    const [record] = await this.db('salary_records')
      .where({ id, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .update(data)
      .returning('*');
    return record;
  }

  async deleteSalaryRecord(id) {
    await this.db('salary_records')
      .where({ id, clinic_id: this.clinicId })  // TX-08: clinic isolation
      .delete();
  }

  getMonthlySalarySummary(year, month) {
    return this.db('salary_records')
      .where({ 'salary_records.year': year, 'salary_records.month': month, 'salary_records.clinic_id': this.clinicId })  // TX-08: clinic isolation
      .join('staff', 'salary_records.staff_id', 'staff.id')
      .select('salary_records.*', 'staff.full_name', 'staff.role', 'staff.status')
      .orderBy('staff.full_name');
  }

  async getDashboardStats() {
    const localTime = new Date(new Date().getTime() + 3 * 3600 * 1000);
    const today = localTime.toISOString().split('T')[0];

    const [totalRow, activeRow, onLeaveRow, presentTodayRow] = await Promise.all([
      this.db('staff')
        .where('clinic_id', this.clinicId)   // TX-08: clinic isolation
        .whereNull('deleted_at')
        .count('id as total')
        .first(),
      this.db('staff')
        .where({ clinic_id: this.clinicId, status: 'active' })  // TX-08: clinic isolation
        .whereNull('deleted_at')
        .count('id as total')
        .first(),
      this.db('staff')
        .where({ clinic_id: this.clinicId, status: 'on-leave' })  // TX-08: clinic isolation
        .whereNull('deleted_at')
        .count('id as total')
        .first(),
      this.db('attendance_logs')
        .where({ clinic_id: this.clinicId, log_date: today, status: 'present' })  // TX-08: clinic isolation
        .count('id as total')
        .first(),
    ]);

    return {
      total: Number(totalRow?.total || 0),
      active: Number(activeRow?.total || 0),
      onLeave: Number(onLeaveRow?.total || 0),
      presentToday: Number(presentTodayRow?.total || 0),
    };
  }
}
