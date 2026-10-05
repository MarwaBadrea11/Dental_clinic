/**
 * TX-03: Admin subscription management service.
 *
 * Handles the business logic for reading and updating a clinic's subscription.
 * This is the temporary management layer until the full Admin-Super panel
 * (TX-04) is implemented. At TX-04 time this service will be imported and
 * extended rather than replaced.
 */

import { AppError, NotFoundError, ValidationError } from '../../../utils/errors.js';

export class SubscriptionService {
  /** @param {import('knex').Knex} db */
  constructor(db) {
    this.db = db;
  }

  // ─── Get subscription for a clinic ─────────────────────────────────────────

  /**
   * Returns the subscription row for the given clinic, or throws 404.
   *
   * @param {string} clinicId
   * @returns {Promise<object>} Full subscription row
   */
  async getByClinicId(clinicId) {
    // Confirm the clinic exists first so we give a clear error message.
    const clinic = await this.db('clinics')
      .where({ id: clinicId })
      .first('id', 'name', 'slug');

    if (!clinic) {
      throw new NotFoundError(`Clinic '${clinicId}' not found`);
    }

    const subscription = await this.db('subscriptions')
      .where({ clinic_id: clinicId })
      .first();

    if (!subscription) {
      throw new NotFoundError(`No subscription found for clinic '${clinicId}'`);
    }

    return { clinic, subscription };
  }

  // ─── Update subscription ────────────────────────────────────────────────────

  /**
   * Partially updates the subscription for the given clinic.
   *
   * Allowed fields: status, plan, trial_ends_at, notes.
   * At least one field must be supplied.
   *
   * @param {string} clinicId
   * @param {object} dto  Validated partial update object.
   * @param {string} [dto.status]
   * @param {string} [dto.plan]
   * @param {string|null} [dto.trial_ends_at]
   * @param {string|null} [dto.notes]
   * @returns {Promise<object>} Updated subscription row
   */
  async updateByClinicId(clinicId, dto) {
    // Confirm the clinic exists.
    const clinic = await this.db('clinics')
      .where({ id: clinicId })
      .first('id', 'name', 'slug');

    if (!clinic) {
      throw new NotFoundError(`Clinic '${clinicId}' not found`);
    }

    // Confirm the subscription exists.
    const existing = await this.db('subscriptions')
      .where({ clinic_id: clinicId })
      .first();

    if (!existing) {
      throw new NotFoundError(`No subscription found for clinic '${clinicId}'`);
    }

    // Build the update payload from only the provided fields.
    const updates = {};
    if (dto.status       !== undefined) updates.status        = dto.status;
    if (dto.plan         !== undefined) updates.plan          = dto.plan;
    if (dto.trial_ends_at !== undefined) updates.trial_ends_at = dto.trial_ends_at ?? null;
    if (dto.notes        !== undefined) updates.notes         = dto.notes ?? null;

    if (Object.keys(updates).length === 0) {
      throw new ValidationError('At least one field must be provided for update');
    }

    // If transitioning to 'active', clear trial_ends_at unless caller
    // explicitly supplies it — prevents a stale trial window lingering.
    if (updates.status === 'active' && dto.trial_ends_at === undefined) {
      updates.trial_ends_at = null;
    }

    const [updated] = await this.db('subscriptions')
      .where({ clinic_id: clinicId })
      .update(updates)
      .returning('*');

    return { clinic, subscription: updated };
  }
}
