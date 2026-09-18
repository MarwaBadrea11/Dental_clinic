/**
 * TX-08: Add clinic_id to staff, attendance_logs, and salary_records tables
 *
 * PATTERN: nullable → backfill → NOT NULL → FK RESTRICT → index
 * (Consistent with TX-01/03/04/06/07 pattern)
 *
 * BACKFILL STRATEGY: Assign all existing rows to "SmileFix Main Clinic" by
 * slug lookup — matching the canonical pattern from TX-01 patients backfill
 * and TX-04 treatments backfill. Does NOT use "first clinic by created_at"
 * (that was an inconsistency introduced in TX-07 inventory migration).
 *
 * THREE TABLES in one migration (all HR-related, same default-clinic target):
 *   1. staff
 *   2. attendance_logs  (FK → staff.id)
 *   3. salary_records   (FK → staff.id)
 *
 * @param {import('knex').Knex} knex
 */
export async function up(knex) {
  console.log('TX-08: Adding clinic_id to staff, attendance_logs, salary_records...');

  // ── Resolve default clinic ──────────────────────────────────────────────────
  const defaultClinic = await knex('clinics')
    .where({ slug: 'smilefix-main-clinic' })
    .first('id', 'name');

  if (!defaultClinic) {
    throw new Error(
      'TX-08: Default clinic "smilefix-main-clinic" not found. ' +
      'Run TX-01 migration first (20260828000000_create_clinics_table.js).'
    );
  }
  console.log(`TX-08: Using default clinic "${defaultClinic.name}" (${defaultClinic.id})`);

  // ══════════════════════════════════════════════════════════════════════════════
  // TABLE 1: staff
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('\nTX-08 [1/3]: Migrating staff table...');

  const [staffBefore] = await knex('staff').count('* as count');
  console.log(`  staff rows before: ${staffBefore.count}`);

  await knex.schema.alterTable('staff', (t) => {
    t.uuid('clinic_id').nullable();
  });

  const staffBackfilled = await knex('staff')
    .whereNull('clinic_id')
    .update({ clinic_id: defaultClinic.id });
  console.log(`  backfilled ${staffBackfilled} staff rows to clinic ${defaultClinic.id}`);

  const [staffNullCheck] = await knex('staff').whereNull('clinic_id').count('* as count');
  if (Number(staffNullCheck.count) > 0) {
    throw new Error(`TX-08: staff backfill failed — ${staffNullCheck.count} rows still NULL`);
  }

  const [staffAfter] = await knex('staff').count('* as count');
  if (String(staffBefore.count) !== String(staffAfter.count)) {
    throw new Error(
      `TX-08: DATA LOSS on staff — before=${staffBefore.count}, after=${staffAfter.count}`
    );
  }

  await knex.schema.alterTable('staff', (t) => {
    t.uuid('clinic_id').notNullable().alter();
  });
  await knex.schema.alterTable('staff', (t) => {
    t.foreign('clinic_id').references('id').inTable('clinics').onDelete('RESTRICT');
    t.index('clinic_id', 'staff_clinic_id_idx');
  });
  console.log('  ✓ staff.clinic_id: NOT NULL, FK, index added');

  // ══════════════════════════════════════════════════════════════════════════════
  // TABLE 2: attendance_logs
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('\nTX-08 [2/3]: Migrating attendance_logs table...');

  const [attBefore] = await knex('attendance_logs').count('* as count');
  console.log(`  attendance_logs rows before: ${attBefore.count}`);

  await knex.schema.alterTable('attendance_logs', (t) => {
    t.uuid('clinic_id').nullable();
  });

  // Derive from the staff member's clinic_id (just set above), not the default
  // clinic directly — this is the correct semantic: an attendance log belongs
  // to whichever clinic the staff member belongs to.
  const attBackfilled = await knex('attendance_logs')
    .whereNull('clinic_id')
    .update({
      clinic_id: knex('staff')
        .select('clinic_id')
        .where('staff.id', knex.raw('attendance_logs.staff_id'))
        .limit(1),
    });
  console.log(`  backfilled ${attBackfilled} attendance_logs rows`);

  // Any orphaned rows (staff_id points to a deleted/missing staff) fall back
  // to the default clinic so the NOT NULL constraint can be applied safely.
  const attOrphans = await knex('attendance_logs').whereNull('clinic_id').count('* as count').first();
  if (Number(attOrphans.count) > 0) {
    console.log(`  WARNING: ${attOrphans.count} attendance_logs have no matching staff — assigning to default clinic`);
    await knex('attendance_logs')
      .whereNull('clinic_id')
      .update({ clinic_id: defaultClinic.id });
  }

  const [attNullCheck] = await knex('attendance_logs').whereNull('clinic_id').count('* as count');
  if (Number(attNullCheck.count) > 0) {
    throw new Error(`TX-08: attendance_logs backfill failed — ${attNullCheck.count} rows still NULL`);
  }

  const [attAfter] = await knex('attendance_logs').count('* as count');
  if (String(attBefore.count) !== String(attAfter.count)) {
    throw new Error(
      `TX-08: DATA LOSS on attendance_logs — before=${attBefore.count}, after=${attAfter.count}`
    );
  }

  await knex.schema.alterTable('attendance_logs', (t) => {
    t.uuid('clinic_id').notNullable().alter();
  });
  await knex.schema.alterTable('attendance_logs', (t) => {
    t.foreign('clinic_id').references('id').inTable('clinics').onDelete('RESTRICT');
    t.index('clinic_id', 'attendance_logs_clinic_id_idx');
  });
  console.log('  ✓ attendance_logs.clinic_id: NOT NULL, FK, index added');

  // ══════════════════════════════════════════════════════════════════════════════
  // TABLE 3: salary_records
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('\nTX-08 [3/3]: Migrating salary_records table...');

  const [salBefore] = await knex('salary_records').count('* as count');
  console.log(`  salary_records rows before: ${salBefore.count}`);

  await knex.schema.alterTable('salary_records', (t) => {
    t.uuid('clinic_id').nullable();
  });

  // Derive from the staff member's clinic_id (consistent with attendance_logs).
  const salBackfilled = await knex('salary_records')
    .whereNull('clinic_id')
    .update({
      clinic_id: knex('staff')
        .select('clinic_id')
        .where('staff.id', knex.raw('salary_records.staff_id'))
        .limit(1),
    });
  console.log(`  backfilled ${salBackfilled} salary_records rows`);

  const salOrphans = await knex('salary_records').whereNull('clinic_id').count('* as count').first();
  if (Number(salOrphans.count) > 0) {
    console.log(`  WARNING: ${salOrphans.count} salary_records have no matching staff — assigning to default clinic`);
    await knex('salary_records')
      .whereNull('clinic_id')
      .update({ clinic_id: defaultClinic.id });
  }

  const [salNullCheck] = await knex('salary_records').whereNull('clinic_id').count('* as count');
  if (Number(salNullCheck.count) > 0) {
    throw new Error(`TX-08: salary_records backfill failed — ${salNullCheck.count} rows still NULL`);
  }

  const [salAfter] = await knex('salary_records').count('* as count');
  if (String(salBefore.count) !== String(salAfter.count)) {
    throw new Error(
      `TX-08: DATA LOSS on salary_records — before=${salBefore.count}, after=${salAfter.count}`
    );
  }

  await knex.schema.alterTable('salary_records', (t) => {
    t.uuid('clinic_id').notNullable().alter();
  });
  await knex.schema.alterTable('salary_records', (t) => {
    t.foreign('clinic_id').references('id').inTable('clinics').onDelete('RESTRICT');
    t.index('clinic_id', 'salary_records_clinic_id_idx');
  });
  console.log('  ✓ salary_records.clinic_id: NOT NULL, FK, index added');

  console.log('\n✓ TX-08 complete: clinic_id added to staff, attendance_logs, salary_records (no data loss)');
}

/**
 * @param {import('knex').Knex} knex
 */
export async function down(knex) {
  console.log('TX-08 rollback: Removing clinic_id from salary_records, attendance_logs, staff...');

  await knex.schema.alterTable('salary_records', (t) => {
    t.dropForeign(['clinic_id']);
    t.dropIndex([], 'salary_records_clinic_id_idx');
    t.dropColumn('clinic_id');
  });

  await knex.schema.alterTable('attendance_logs', (t) => {
    t.dropForeign(['clinic_id']);
    t.dropIndex([], 'attendance_logs_clinic_id_idx');
    t.dropColumn('clinic_id');
  });

  await knex.schema.alterTable('staff', (t) => {
    t.dropForeign(['clinic_id']);
    t.dropIndex([], 'staff_clinic_id_idx');
    t.dropColumn('clinic_id');
  });

  console.log('✓ TX-08 rollback complete');
}
