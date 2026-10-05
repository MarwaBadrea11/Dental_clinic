/**
 * TX-04: Zod schema for POST /api/v1/auth/register-clinic
 */

import { z } from 'zod';

const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
  .regex(/[0-9]/, 'Password must contain at least one digit')
  .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character');

/**
 * Derives a URL-safe slug from a clinic name:
 *   "Bright Smile Dental!" → "bright-smile-dental"
 */
export function slugify(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')   // strip special chars
    .trim()
    .replace(/\s+/g, '-')           // spaces → hyphens
    .replace(/-+/g, '-')            // collapse multiple hyphens
    .slice(0, 100);                 // max slug length
}

export const RegisterClinicSchema = z.object({
  // ── Clinic fields ──────────────────────────────────────────────────────────
  clinic_name: z
    .string()
    .min(2, 'Clinic name must be at least 2 characters')
    .max(255),

  // Optional — auto-derived from clinic_name if omitted.
  clinic_slug: z
    .string()
    .min(2)
    .max(100)
    .regex(/^[a-z0-9-]+$/, 'Slug may only contain lowercase letters, digits, and hyphens')
    .optional(),

  // ── Admin user fields ──────────────────────────────────────────────────────
  admin_name: z
    .string()
    .min(2, 'Admin name must be at least 2 characters')
    .max(100),

  admin_email: z
    .string()
    .email('Invalid email address'),

  admin_password: passwordSchema,
});
