/**
 * AuditService
 * ─────────────────────────────────────────────────────────────────────────────
 * Reusable service for writing to the audit_logs table.
 * Designed to be injected anywhere — Fastify hooks, controllers, auth flows.
 *
 * TX-13: The constructor now requires clinicId. Every audit row MUST be
 * stamped with the acting user's clinic_id so audit logs can be scoped
 * per-clinic in reports and admin views.
 *
 * Usage:
 *   const audit = new AuditService(request.server.db, request.user.clinic_id);
 *   await audit.log({ action: 'UPDATE', resource: 'patients', resourceId: id,
 *                     userId: request.user.sub, previousValue: old, newValue: updated,
 *                     ip: request.ip, userAgent: request.headers['user-agent'] });
 */

/** @typedef {'CREATE'|'UPDATE'|'DELETE'|'LOGIN'|'LOGOUT'|'LOGIN_FAILED'|'PERMISSION_DENIED'} AuditAction */

/**
 * @typedef {Object} AuditEntry
 * @property {AuditAction}  action
 * @property {string}       resource       - table name (e.g. 'patients')
 * @property {string}       [resourceId]   - PK of the affected row
 * @property {string}       [userId]       - actor's user id
 * @property {object}       [previousValue]
 * @property {object}       [newValue]
 * @property {string}       [ip]
 * @property {string}       [userAgent]
 */

export class AuditService {
  /**
   * @param {import('knex').Knex} db
   * @param {string} clinicId  — TX-13: required; every audit row must be clinic-scoped
   */
  constructor(db, clinicId) {
    this.db = db;
    this.clinicId = clinicId;
  }

  /**
   * Write a single audit entry. Fire-and-forget safe — errors are swallowed so
   * a logging failure never breaks the main request.
   *
   * TX-13: clinic_id is stamped from this.clinicId — never trusted from the entry.
   *
   * @param {AuditEntry} entry
   * @returns {Promise<void>}
   */
  async log(entry) {
    try {
      // TX-13: strip any caller-supplied clinic_id and stamp from this.clinicId
      await this.db('audit_logs').insert({
        clinic_id:      this.clinicId,
        user_id:        entry.userId   ?? null,
        action:         entry.action,
        resource:       entry.resource,
        resource_id:    entry.resourceId ?? null,
        previous_value: entry.previousValue ? JSON.stringify(entry.previousValue) : null,
        new_value:      entry.newValue      ? JSON.stringify(entry.newValue)      : null,
        ip_address:     entry.ip            ?? null,
        user_agent:     entry.userAgent     ?? null,
      });
    } catch (err) {
      // Never let audit failures surface to the caller
      console.error('[AuditService] Failed to write audit log:', err?.message);
    }
  }

  /**
   * Query audit logs with optional filters.
   * TX-13: scoped to this.clinicId so each clinic only sees its own trail.
   *
   * @param {{ resource?: string, resourceId?: string, userId?: string,
   *           action?: AuditAction, from?: string, to?: string,
   *           page?: number, limit?: number }} filters
   */
  async query({ resource, resourceId, userId, action, from, to, page = 1, limit = 50 } = {}) {
    const q = this.db('audit_logs as al')
      .where('al.clinic_id', this.clinicId)  // TX-13: clinic isolation
      .leftJoin('users as u', 'al.user_id', 'u.id')
      .select(
        'al.id', 'al.action', 'al.resource', 'al.resource_id',
        'al.previous_value', 'al.new_value',
        'al.ip_address', 'al.user_agent', 'al.created_at',
        'u.username as actor_username', 'u.email as actor_email', 'u.role as actor_role',
      )
      .orderBy('al.created_at', 'desc');

    if (resource)   q.where('al.resource', resource);
    if (resourceId) q.where('al.resource_id', resourceId);
    if (userId)     q.where('al.user_id', userId);
    if (action)     q.where('al.action', action);
    if (from)       q.where('al.created_at', '>=', from);
    if (to)         q.where('al.created_at', '<=', `${to}T23:59:59Z`);

    const [{ count }] = await q.clone().clearSelect().count('al.id as count');
    const data = await q.limit(limit).offset((page - 1) * limit);

    return { data, total: Number(count), page, limit };
  }
}
