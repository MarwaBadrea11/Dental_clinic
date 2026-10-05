/**
 * Migration: TX-04 step 1/2 — Add ADMIN_SUPER to the Role enum.
 *
 * IMPORTANT: This migration MUST run outside a transaction.
 * Postgres does not allow ALTER TYPE ... ADD VALUE inside a transaction block
 * (the new value is not visible to subsequent statements in the same txn).
 * Knex honours `config.transaction = false` to skip wrapping in BEGIN/COMMIT.
 *
 * This migration ONLY adds the enum value; the column + constraint
 * changes are in the next migration (20260918000001), which runs in a normal
 * transaction after this one commits.
 *
 * @param {import('knex').Knex} knex
 */
export async function up(knex) {
  await knex.raw(`ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'ADMIN_SUPER'`);
  console.log('✓ Added ADMIN_SUPER to Role enum');
}

/**
 * @param {import('knex').Knex} knex
 */
export async function down(_knex) {
  // PostgreSQL does not support removing enum values without recreating the
  // entire type. This migration is intentionally irreversible.
  console.log('↩ ADMIN_SUPER enum value cannot be removed (Postgres limitation).');
}

// Tell Knex NOT to wrap this migration in a transaction —
// ALTER TYPE ADD VALUE is not transactional in Postgres.
export const config = { transaction: false };
