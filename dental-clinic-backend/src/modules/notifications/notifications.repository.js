/**
 * NotificationsRepository
 *
 * All SQL for the notifications table lives here.
 * Every method works in terms of snake_case columns and returns raw DB rows —
 * formatting to camelCase is the service's responsibility.
 *
 * TX-10: Every query is scoped to this.clinicId. The constructor now requires
 * a clinicId parameter — callers must source it from request.clinicId (set by
 * attachClinicContext middleware) or from an explicit per-clinic context.
 */
export class NotificationsRepository {
  /**
   * @param {import('knex').Knex} db
   * @param {string} clinicId  — TX-10: required for clinic isolation
   */
  constructor(db, clinicId) {
    this.db = db;
    this.clinicId = clinicId;
  }

  // ── Queries ────────────────────────────────────────────────────────────────

  /**
   * Return all notifications for a user within this clinic
   * (own + broadcasts scoped to this clinic where user_id IS NULL),
   * newest first, limited to `limit` rows.
   *
   * @param {string}  userId
   * @param {object}  [opts]
   * @param {boolean} [opts.unreadOnly]
   * @param {number}  [opts.limit=50]
   * @param {number}  [opts.offset=0]
   */
  async findByUser(userId, { unreadOnly = false, limit = 50, offset = 0 } = {}) {
    // TX-10: scope to clinic_id on ALL rows (user-targeted and broadcasts)
    const q = this.db('notifications')
      .where('clinic_id', this.clinicId)
      .where(function () {
        this.where('user_id', userId).orWhereNull('user_id');
      })
      .orderBy('created_at', 'desc')
      .limit(limit)
      .offset(offset)
      .select('*');

    if (unreadOnly) q.where('is_read', false);

    return q;
  }

  /**
   * Count unread notifications for a user within this clinic.
   * @param {string} userId
   */
  async countUnread(userId) {
    // TX-10: scope to clinic_id
    const [{ count }] = await this.db('notifications')
      .where('clinic_id', this.clinicId)
      .where(function () {
        this.where('user_id', userId).orWhereNull('user_id');
      })
      .where('is_read', false)
      .count('id as count');
    return Number(count);
  }

  /**
   * Find a single notification by id, scoped to this clinic.
   * Returns undefined if the notification belongs to a different clinic.
   * @param {string} id
   */
  async findById(id) {
    // TX-10: scope to clinic_id so cross-clinic ID lookup returns undefined
    return this.db('notifications')
      .where({ id, clinic_id: this.clinicId })
      .first();
  }

  // ── Mutations ──────────────────────────────────────────────────────────────

  /**
   * Insert a new notification row and return it.
   * clinic_id is always stamped from this.clinicId — never trusted from data.
   * @param {object} data
   */
  async create(data) {
    // TX-10: inject clinic_id, strip it from data to prevent caller override
    const { clinic_id: _ignored, ...rest } = data;
    const [row] = await this.db('notifications')
      .insert({ ...rest, clinic_id: this.clinicId })
      .returning('*');
    return row;
  }

  /**
   * Mark a single notification as read — scoped to this clinic.
   * Returns the number of rows updated (0 = not found / not owned / wrong clinic).
   *
   * @param {string} id
   * @param {string} userId  - only mark rows owned by this user (or broadcasts)
   */
  async markRead(id, userId) {
    // TX-10: add clinic_id scope to prevent cross-clinic mutation
    return this.db('notifications')
      .where({ id, clinic_id: this.clinicId })
      .where(function () {
        this.where('user_id', userId).orWhereNull('user_id');
      })
      .update({ is_read: true });
  }

  /**
   * Mark ALL notifications for a user as read, within this clinic.
   * @param {string} userId
   */
  async markAllRead(userId) {
    // TX-10: scope to clinic_id
    return this.db('notifications')
      .where('clinic_id', this.clinicId)
      .where(function () {
        this.where('user_id', userId).orWhereNull('user_id');
      })
      .where('is_read', false)
      .update({ is_read: true });
  }

  /**
   * Delete a single notification by id (owner-scoped, clinic-scoped).
   * @param {string} id
   * @param {string} userId
   */
  async delete(id, userId) {
    // TX-10: add clinic_id scope so cross-clinic deletes return 0
    return this.db('notifications')
      .where({ id, clinic_id: this.clinicId })
      .where(function () {
        this.where('user_id', userId).orWhereNull('user_id');
      })
      .delete();
  }

  /**
   * Delete all notifications older than `days` days FOR THIS CLINIC ONLY.
   *
   * TX-10 FIX: Previously this was a global unscoped delete across all clinics,
   * which is a data-integrity bug — a cleanup job for Clinic A must not delete
   * Clinic B's notification history.
   *
   * The clinicId is sourced from this.clinicId (set at construction time).
   * Background jobs that call this must instantiate one repository per clinic
   * and call deleteOlderThan() on each.
   *
   * @param {number} days  - must be a positive integer
   */
  async deleteOlderThan(days) {
    if (!Number.isInteger(days) || days < 1) {
      throw new Error(`deleteOlderThan: invalid days value "${days}"`);
    }
    // TX-10: scoped to this.clinicId — never a global delete
    return this.db('notifications')
      .where('clinic_id', this.clinicId)
      .where('created_at', '<', this.db.raw(`NOW() - INTERVAL '${days} days'`))
      .delete();
  }
}
