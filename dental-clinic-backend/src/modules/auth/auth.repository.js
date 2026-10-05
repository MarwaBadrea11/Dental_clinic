export class AuthRepository {
  /** @param {import('knex').Knex} db */
  constructor(db) {
    this.db = db;
  }

  // ─── User queries ────────────────────────────────────────────────────────────

  findUserByEmail(email) {
    return this.db('users').where({ email }).first();
  }

  findUserById(id) {
    return this.db('users').where({ id }).first();
  }

  async createUser({ username, email, passwordHash, role, clinicId }) {
    const [user] = await this.db('users')
      .insert({
        username,
        email,
        password_hash: passwordHash,
        role,
        // clinic_id is required for all roles except ADMIN_SUPER (enforced by
        // DB CHECK constraint). Passing undefined lets Postgres apply its default
        // (NULL), which is valid only for ADMIN_SUPER.
        ...(clinicId !== undefined ? { clinic_id: clinicId } : {}),
      })
      .returning('*');
    return user;
  }

  async incrementFailedLogin(userId) {
    const [user] = await this.db('users')
      .where({ id: userId })
      .increment('failed_login_count', 1)
      .returning('*');
    return user;
  }

  async lockAccount(userId, until) {
    const [user] = await this.db('users')
      .where({ id: userId })
      .update({ locked_until: until })
      .returning('*');
    return user;
  }

  async resetFailedLogin(userId) {
    const [user] = await this.db('users')
      .where({ id: userId })
      .update({ failed_login_count: 0, locked_until: null, last_login_at: new Date() })
      .returning('*');
    return user;
  }

  // ─── Refresh token queries ───────────────────────────────────────────────────

  async storeRefreshToken({ userId, tokenHash, expiresAt }) {
    const [token] = await this.db('refresh_tokens')
      .insert({ user_id: userId, token_hash: tokenHash, expires_at: expiresAt })
      .returning('*');
    return token;
  }

  findRefreshToken(tokenHash) {
    return this.db('refresh_tokens').where({ token_hash: tokenHash }).first();
  }

  async revokeRefreshToken(id) {
    const [token] = await this.db('refresh_tokens')
      .where({ id })
      .update({ revoked_at: new Date() })
      .returning('*');
    return token;
  }

  async updatePasswordHash(userId, passwordHash) {
    const [user] = await this.db('users')
      .where({ id: userId })
      .update({ password_hash: passwordHash })
      .returning('*');
    return user;
  }

  async updateUserProfile(userId, data) {
    const [user] = await this.db('users')
      .where({ id: userId })
      .update({ ...data, updated_at: new Date() })
      .returning('*');
    return user;
  }

  findLinkedPatient(userId) {
    const db = this.db;
    return db('patients as p')
      .whereNull('p.deleted_at')
      .join('users as u', function () {
        this.on(db.raw('LOWER(p.email) = LOWER(u.email)'))
          .orOn(db.raw('p.phone = u.username'));
      })
      .where('u.id', userId)
      .select('p.*')
      .first();
  }

  revokeAllUserTokens(userId) {
    return this.db('refresh_tokens')
      .where({ user_id: userId, revoked_at: null })
      .update({ revoked_at: new Date() });
  }

  // ─── Audit log ───────────────────────────────────────────────────────────────

  /**
   * TX-13: clinicId is now required for clinic-scoped operations.
   * TX-04: ADMIN_SUPER users have no clinic_id (null). We skip the audit log
   * insert for null clinicId rather than violating the NOT NULL constraint.
   * Platform-level ADMIN_SUPER actions are visible in the server logs instead.
   */
  async createAuditLog({ userId, action, resource, resourceId, previousValue, newValue, ipAddress, userAgent, clinicId }) {
    // Skip audit log for ADMIN_SUPER actions (no clinic_id → would violate NOT NULL)
    if (clinicId == null) return;

    await this.db('audit_logs').insert({
      clinic_id:      clinicId,
      user_id:        userId ?? null,
      action,
      resource,
      resource_id:    resourceId ?? null,
      previous_value: previousValue ? JSON.stringify(previousValue) : null,
      new_value:      newValue ? JSON.stringify(newValue) : null,
      ip_address:     ipAddress ?? null,
      user_agent:     userAgent ?? null,
    });
  }

  // ─── Patient auto-creation (PATIENT self-registration) ───────────────────────

  /**
   * Creates a minimal patient record linked by email.
   * Called automatically when a user registers with role=PATIENT.
   * Skips creation if a patient with that email already exists.
   */
  async createPatientRecord({ first_name, last_name, email, phone, national_id, date_of_birth, gender }) {
    // Check for existing patient by email to avoid duplicates
    const existing = await this.db('patients')
      .whereRaw('LOWER(email) = LOWER(?)', [email])
      .whereNull('deleted_at')
      .first();

    if (existing) return existing;

    // Ensure national_id is unique — if a collision exists, append a suffix
    let safeNationalId = national_id;
    const idConflict = await this.db('patients')
      .where({ national_id })
      .whereNull('deleted_at')
      .first();
    if (idConflict) {
      safeNationalId = `${national_id}-${Date.now()}`;
    }

    const [patient] = await this.db('patients')
      .insert({
        first_name,
        last_name,
        email,
        phone:        phone || '',
        national_id:  safeNationalId,
        date_of_birth,
        gender,
      })
      .returning('*');

    return patient;
  }
}
