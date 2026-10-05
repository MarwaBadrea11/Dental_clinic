/**
 * TX-04: Clinic self-registration service.
 *
 * Creates a clinic + trial subscription + ADMIN user in a single DB
 * transaction so a partial failure leaves no orphaned rows.
 *
 * Trial window: 14 days from the moment of registration (configurable via
 * TRIAL_DAYS env var; falls back to 14 if not set).
 */

import { hashPassword } from '../../utils/password.js';
import { ConflictError } from '../../utils/errors.js';
import { env } from '../../config/env.js';
import { slugify } from './register-clinic.schema.js';

const TRIAL_DAYS = parseInt(process.env.TRIAL_DAYS ?? '14', 10);

export class RegisterClinicService {
  /** @param {import('knex').Knex} db */
  constructor(db) {
    this.db = db;
  }

  /**
   * Registers a new clinic end-to-end.
   *
   * @param {object} dto
   * @param {string}  dto.clinic_name
   * @param {string}  [dto.clinic_slug]   Optional — auto-derived if omitted.
   * @param {string}  dto.admin_name
   * @param {string}  dto.admin_email
   * @param {string}  dto.admin_password
   *
   * @returns {Promise<{clinic, subscription, user}>}
   */
  async register(dto) {
    const slug = dto.clinic_slug?.trim() || slugify(dto.clinic_name);

    // ── Pre-flight uniqueness checks (outside txn for clear 409 messages) ───
    const existingSlug = await this.db('clinics').where({ slug }).first('id');
    if (existingSlug) {
      throw new ConflictError(
        `A clinic with the slug '${slug}' already exists. Please choose a different clinic name.`,
      );
    }

    const existingEmail = await this.db('users')
      .whereRaw('LOWER(email) = LOWER(?)', [dto.admin_email])
      .first('id');
    if (existingEmail) {
      throw new ConflictError(
        `The email address '${dto.admin_email}' is already registered.`,
      );
    }

    // ── Hash password before entering the transaction ───────────────────────
    const passwordHash = await hashPassword(dto.admin_password, env.BCRYPT_ROUNDS);

    // ── Single transaction: clinic → subscription → user ────────────────────
    return this.db.transaction(async (trx) => {
      // 1. Create clinic
      const [clinic] = await trx('clinics')
        .insert({ name: dto.clinic_name, slug })
        .returning('*');

      // 2. Create trial subscription (14-day window)
      const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
      const [subscription] = await trx('subscriptions')
        .insert({
          clinic_id:     clinic.id,
          plan:          'trial',
          status:        'trial',
          trial_ends_at: trialEndsAt,
        })
        .returning('*');

      // 3. Create ADMIN user scoped to the new clinic
      const [user] = await trx('users')
        .insert({
          username:      dto.admin_name,
          email:         dto.admin_email,
          password_hash: passwordHash,
          role:          'ADMIN',
          clinic_id:     clinic.id,
          is_active:     true,
        })
        .returning(['id', 'username', 'email', 'role', 'clinic_id', 'created_at']);

      return { clinic, subscription, user };
    });
  }
}
