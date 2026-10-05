/**
 * Migration: TX-04 step 2/2 — Relax users.clinic_id for ADMIN_SUPER.
 *
 * Depends on 20260918000000 being committed first (enum value must exist
 * before a CHECK constraint can reference it).
 *
 * Steps:
 *  1. Alter users.clinic_id from NOT NULL → NULLABLE.
 *  2. Add a CHECK constraint that enforces clinic_id IS NOT NULL for every
 *     role EXCEPT 'ADMIN_SUPER', preserving the DB-level guarantee for all
 *     existing roles.
 *
 * @param {import('knex').Knex} knex
 */
export async function up(knex) {
  // ── 1. Drop the NOT NULL constraint ──────────────────────────────────────
  await knex.raw(`ALTER TABLE users ALTER COLUMN clinic_id DROP NOT NULL`);

  // ── 2. Add CHECK: clinic_id must be non-NULL for every role except ADMIN_SUPER ──
  await knex.raw(`
    ALTER TABLE users
    ADD CONSTRAINT users_clinic_id_required_for_non_super
    CHECK (role = 'ADMIN_SUPER' OR clinic_id IS NOT NULL)
  `);

  console.log('✓ users.clinic_id is now NULLABLE (ADMIN_SUPER only)');
  console.log('✓ CHECK constraint added: clinic_id NOT NULL for all non-ADMIN_SUPER roles');
}

/**
 * @param {import('knex').Knex} knex
 */
export async function down(knex) {
  await knex.raw(`
    ALTER TABLE users
    DROP CONSTRAINT IF EXISTS users_clinic_id_required_for_non_super
  `);

  // Restore NOT NULL — will fail if any ADMIN_SUPER user has NULL clinic_id.
  await knex.raw(`ALTER TABLE users ALTER COLUMN clinic_id SET NOT NULL`);

  console.log('✓ Restored users.clinic_id NOT NULL');
  console.log('✓ Dropped CHECK constraint');
}
