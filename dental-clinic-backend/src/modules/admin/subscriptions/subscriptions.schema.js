/**
 * TX-03: Admin subscriptions schema — Zod validation shapes.
 */

import { z } from 'zod';

export const VALID_STATUSES = ['trial', 'active', 'suspended', 'cancelled'];
export const VALID_PLANS    = ['trial', 'basic', 'professional', 'enterprise'];

/**
 * Body schema for PATCH /api/v1/admin/subscriptions/:clinicId
 *
 * All fields are optional so the caller can update only what changed.
 * At least one field must be present (validated in the service layer).
 */
export const UpdateSubscriptionSchema = z.object({
  status: z
    .enum(['trial', 'active', 'suspended', 'cancelled'])
    .optional(),

  plan: z
    .string()
    .min(1)
    .max(50)
    .optional(),

  trial_ends_at: z
    .string()
    .datetime({ offset: true })
    .nullable()
    .optional(),
    // ISO-8601 string or null to clear the trial expiry.

  notes: z
    .string()
    .max(1000)
    .nullable()
    .optional(),
});
