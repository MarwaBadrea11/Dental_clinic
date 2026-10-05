/**
 * Migration: Create subscriptions table
 *
 * TX-03: Replace hardware-license system with a subscription model.
 *
 * Design decisions:
 *  - UNIQUE(clinic_id): one active subscription row per clinic.
 *  - status as VARCHAR + CHECK constraint (not a Postgres ENUM) so we can
 *    add new values in the future without ALTER TYPE.
 *  - plan as unconstrained VARCHAR — Admin-Super can introduce new plan names
 *    without a schema migration.
 *  - trial_ends_at is NULLABLE: a NULL means "no expiry enforced yet".
 *  - notes is NULLABLE: free-text field for manual Admin-Super notes.
 *
 * Backfill:
 *  Every existing clinic is inserted with status = 'active' so live instances
 *  are not broken. New clinics created after this migration will receive
 *  status = 'trial' at the application layer (clinic creation endpoint / seed).
 *
 * @param {import('knex').Knex} knex
 */
export async function up(knex) {
  await knex.schema.createTable('subscriptions', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    t.uuid('clinic_id')
      .notNullable()
      .unique()                         // one subscription per clinic
      .references('id')
      .inTable('clinics')
      .onDelete('CASCADE')              // remove subscription when clinic is deleted
      .onUpdate('CASCADE');

    t.string('plan', 50).notNullable().defaultTo('trial');
    // Allowed plan values are intentionally not constrained by CHECK so that
    // new plan tiers can be introduced without a schema change.

    t.string('status', 20).notNullable().defaultTo('trial');
    // CHECK constraint enforces the four valid lifecycle states.

    t.timestamp('trial_ends_at', { useTz: true }).nullable();
    // NULL = no expiry enforced. Set to NOW() + N days when trial starts.

    t.text('notes').nullable();
    // Free-text field for Admin-Super manual management notes.

    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());

    t.index(['clinic_id']);
    t.index(['status']);
  });

  // Add CHECK constraint for the four valid status values.
  await knex.raw(`
    ALTER TABLE subscriptions
    ADD CONSTRAINT subscriptions_status_check
    CHECK (status IN ('trial', 'active', 'suspended', 'cancelled'));
  `);

  // Auto-maintain updated_at via the shared set_updated_at() trigger function
  // (created in the core tables migration).
  await knex.raw(`
    CREATE TRIGGER set_updated_at_subscriptions
    BEFORE UPDATE ON subscriptions
    FOR EACH ROW
    EXECUTE FUNCTION set_updated_at();
  `);

  // ── Backfill ────────────────────────────────────────────────────────────────
  // Every clinic that existed before this migration is already live and
  // operational, so it receives status = 'active' (not 'trial').
  // trial_ends_at is NULL because active clinics have no trial expiry.
  await knex.raw(`
    INSERT INTO subscriptions (clinic_id, plan, status, trial_ends_at, created_at, updated_at)
    SELECT
      id,
      'professional'        AS plan,
      'active'              AS status,
      NULL                  AS trial_ends_at,
      NOW()                 AS created_at,
      NOW()                 AS updated_at
    FROM clinics;
  `);

  console.log('✓ Created subscriptions table and backfilled existing clinics to status=active');
}

/**
 * @param {import('knex').Knex} knex
 */
export async function down(knex) {
  await knex.schema.dropTableIfExists('subscriptions');
  console.log('✓ Dropped subscriptions table');
}
