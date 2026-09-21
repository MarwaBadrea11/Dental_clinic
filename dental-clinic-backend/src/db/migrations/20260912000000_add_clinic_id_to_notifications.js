/**
 * TX-10: Add clinic_id to notifications table
 *
 * PATTERN: nullable → backfill → NOT NULL → FK RESTRICT → index
 * (Consistent with TX-01/03/04/06/07/08/09 pattern)
 *
 * BACKFILL STRATEGY:
 *   Notifications are linked to users via user_id.
 *   We derive clinic_id by joining to users.clinic_id.
 *
 *   Special case: broadcast notifications (user_id IS NULL) have no user to
 *   derive a clinic from. These are assigned to the default clinic on backfill
 *   — this is semantically acceptable because broadcasts were always
 *   single-tenant (there was only one clinic before TX-02).
 *
 *   After TX-10, new broadcasts must be created per-clinic (one row per clinic)
 *   by the caller — the column is NOT NULL, so a null clinic_id is no longer
 *   possible.
 *
 * @param {import('knex').Knex} knex
 */
export async function up(knex) {
  console.log('TX-10: Adding clinic_id to notifications...');

  // ── Resolve default clinic (for broadcast rows + orphan fallback) ──────────
  const defaultClinic = await knex('clinics')
    .where({ slug: 'smilefix-main-clinic' })
    .first('id', 'name');

  if (!defaultClinic) {
    throw new Error(
      'TX-10: Default clinic "smilefix-main-clinic" not found. ' +
      'Run TX-01 migration first (20260828000000_create_clinics_table.js).'
    );
  }
  console.log(`TX-10: Using default clinic "${defaultClinic.name}" (${defaultClinic.id})`);

  const [before] = await knex('notifications').count('* as count');
  console.log(`  notifications rows before: ${before.count}`);

  // Step 1: Add nullable column
  await knex.schema.alterTable('notifications', (t) => {
    t.uuid('clinic_id').nullable();
  });

  // Step 2a: Backfill user-targeted notifications via users.clinic_id
  const userBackfilled = await knex('notifications')
    .whereNotNull('user_id')
    .whereNull('clinic_id')
    .update({
      clinic_id: knex('users')
        .select('clinic_id')
        .where('users.id', knex.raw('notifications.user_id'))
        .limit(1),
    });
  console.log(`  backfilled ${userBackfilled} user-targeted notification rows via user_id → users.clinic_id`);

  // Step 2b: Backfill broadcast notifications (user_id IS NULL) → default clinic
  const broadcastBackfilled = await knex('notifications')
    .whereNull('user_id')
    .whereNull('clinic_id')
    .update({ clinic_id: defaultClinic.id });
  console.log(`  backfilled ${broadcastBackfilled} broadcast notification rows to default clinic`);

  // Step 2c: Orphan fallback — user_id pointed to a deleted user with no clinic
  const orphans = await knex('notifications').whereNull('clinic_id').count('* as count').first();
  if (Number(orphans.count) > 0) {
    console.log(`  WARNING: ${orphans.count} notifications have no resolvable clinic — assigning to default clinic`);
    await knex('notifications')
      .whereNull('clinic_id')
      .update({ clinic_id: defaultClinic.id });
  }

  // Step 3: Verify zero NULLs remain
  const [nullCheck] = await knex('notifications').whereNull('clinic_id').count('* as count');
  if (Number(nullCheck.count) > 0) {
    throw new Error(`TX-10: notifications backfill failed — ${nullCheck.count} rows still NULL`);
  }

  // Step 4: Data loss check
  const [after] = await knex('notifications').count('* as count');
  if (String(before.count) !== String(after.count)) {
    throw new Error(
      `TX-10: DATA LOSS on notifications — before=${before.count}, after=${after.count}`
    );
  }

  // Step 5: Make NOT NULL
  await knex.schema.alterTable('notifications', (t) => {
    t.uuid('clinic_id').notNullable().alter();
  });

  // Step 6: FK + index
  await knex.schema.alterTable('notifications', (t) => {
    t.foreign('clinic_id').references('id').inTable('clinics').onDelete('RESTRICT');
    t.index('clinic_id', 'notifications_clinic_id_idx');
  });

  console.log('  ✓ notifications.clinic_id: NOT NULL, FK, index added');
  console.log('\n✓ TX-10 complete: clinic_id added to notifications (no data loss)');
}

/**
 * @param {import('knex').Knex} knex
 */
export async function down(knex) {
  console.log('TX-10 rollback: Removing clinic_id from notifications...');

  await knex.schema.alterTable('notifications', (t) => {
    t.dropForeign(['clinic_id']);
    t.dropIndex([], 'notifications_clinic_id_idx');
    t.dropColumn('clinic_id');
  });

  console.log('✓ TX-10 rollback complete');
}
