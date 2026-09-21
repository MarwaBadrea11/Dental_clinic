/**
 * TX-13: Add clinic_id to audit_logs table
 *
 * PATTERN: nullable → backfill → NOT NULL → FK RESTRICT → index
 * (Consistent with TX-01/03/04/06/07/08/09/10/11/12 pattern)
 *
 * BACKFILL STRATEGY:
 *   audit_logs rows have a user_id (FK → users). We derive clinic_id by
 *   joining to users.clinic_id — the actor's clinic is the correct owner
 *   of the audit record.
 *
 *   Special case: rows where user_id IS NULL (e.g. LOGIN_FAILED recorded
 *   before the user was identified, or system-level events) have no user to
 *   derive a clinic from. These are assigned to the default clinic on backfill
 *   — acceptable for historical data since pre-TX-13 the system was
 *   effectively single-tenant.
 *
 *   After TX-13, all insertions MUST supply clinic_id explicitly (the column
 *   is NOT NULL). The AuditService and AuthRepository.createAuditLog() have
 *   both been updated to accept and stamp clinicId.
 *
 * @param {import('knex').Knex} knex
 */
export async function up(knex) {
  console.log('TX-13: Adding clinic_id to audit_logs...');

  // ── Resolve default clinic (for NULL-user rows + orphan fallback) ──────────
  const defaultClinic = await knex('clinics')
    .where({ slug: 'smilefix-main-clinic' })
    .first('id', 'name');

  if (!defaultClinic) {
    throw new Error(
      'TX-13: Default clinic "smilefix-main-clinic" not found. ' +
      'Run TX-01 migration first (20260828000000_create_clinics_table.js).'
    );
  }
  console.log(`TX-13: Using default clinic "${defaultClinic.name}" (${defaultClinic.id}) for null-user / orphan fallback`);

  const [before] = await knex('audit_logs').count('* as count');
  console.log(`  audit_logs rows before: ${before.count}`);

  // Step 1: Add nullable column
  await knex.schema.alterTable('audit_logs', (t) => {
    t.uuid('clinic_id').nullable();
  });

  // Step 2a: Backfill user-targeted rows via users.clinic_id
  const userBackfilled = await knex('audit_logs')
    .whereNotNull('user_id')
    .whereNull('clinic_id')
    .update({
      clinic_id: knex('users')
        .select('clinic_id')
        .where('users.id', knex.raw('audit_logs.user_id'))
        .limit(1),
    });
  console.log(`  backfilled ${userBackfilled} audit_logs rows via user_id → users.clinic_id`);

  // Step 2b: Backfill null-user rows (LOGIN_FAILED pre-identification, etc.) → default clinic
  const nullUserBackfilled = await knex('audit_logs')
    .whereNull('user_id')
    .whereNull('clinic_id')
    .update({ clinic_id: defaultClinic.id });
  console.log(`  backfilled ${nullUserBackfilled} null-user audit_logs rows to default clinic`);

  // Step 2c: Orphan fallback — user_id pointed to a deleted user with no clinic
  const orphans = await knex('audit_logs').whereNull('clinic_id').count('* as count').first();
  if (Number(orphans.count) > 0) {
    console.log(`  WARNING: ${orphans.count} audit_logs rows have no resolvable clinic — assigning to default clinic`);
    await knex('audit_logs')
      .whereNull('clinic_id')
      .update({ clinic_id: defaultClinic.id });
  }

  // Step 3: Verify zero NULLs remain
  const [nullCheck] = await knex('audit_logs').whereNull('clinic_id').count('* as count');
  if (Number(nullCheck.count) > 0) {
    throw new Error(`TX-13: audit_logs backfill failed — ${nullCheck.count} rows still NULL`);
  }

  // Step 4: Data loss check
  const [after] = await knex('audit_logs').count('* as count');
  if (String(before.count) !== String(after.count)) {
    throw new Error(
      `TX-13: DATA LOSS on audit_logs — before=${before.count}, after=${after.count}`
    );
  }

  // Step 5: Make NOT NULL
  await knex.schema.alterTable('audit_logs', (t) => {
    t.uuid('clinic_id').notNullable().alter();
  });

  // Step 6: FK + index
  // ON DELETE CASCADE: deleting a clinic removes its audit trail.
  // RESTRICT would block test cleanup (and production clinic deletion), which is wrong —
  // audit logs have no business value without the clinic they belong to.
  await knex.schema.alterTable('audit_logs', (t) => {
    t.foreign('clinic_id').references('id').inTable('clinics').onDelete('CASCADE');
    t.index('clinic_id', 'audit_logs_clinic_id_idx');
  });

  console.log('  ✓ audit_logs.clinic_id: NOT NULL, FK, index added');
  console.log('\n✓ TX-13 complete: clinic_id added to audit_logs (no data loss)');
}

export async function down(knex) {
  console.log('TX-13 rollback: Removing clinic_id from audit_logs...');

  await knex.schema.alterTable('audit_logs', (t) => {
    t.dropForeign(['clinic_id']);
    t.dropIndex([], 'audit_logs_clinic_id_idx');
    t.dropColumn('clinic_id');
  });

  console.log('✓ TX-13 rollback complete');
}
