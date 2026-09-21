/**
 * TX-11: Add clinic_id to patient_notes table
 *
 * PATTERN: nullable → backfill → NOT NULL → FK RESTRICT → index
 * (Consistent with TX-01/03/04/06/07/08/09/10 pattern)
 *
 * BACKFILL STRATEGY:
 *   patient_notes is directly linked to patients via patient_id.
 *   We derive clinic_id by joining to patients.clinic_id — semantically
 *   correct: a clinical note belongs to whichever clinic the patient belongs to.
 *   Any orphaned rows (patient deleted / missing) fall back to the default clinic
 *   so the NOT NULL constraint can be applied safely.
 *
 * @param {import('knex').Knex} knex
 */
export async function up(knex) {
  console.log('TX-11: Adding clinic_id to patient_notes...');

  // ── Resolve default clinic (fallback for orphaned rows only) ───────────────
  const defaultClinic = await knex('clinics')
    .where({ slug: 'smilefix-main-clinic' })
    .first('id', 'name');

  if (!defaultClinic) {
    throw new Error(
      'TX-11: Default clinic "smilefix-main-clinic" not found. ' +
      'Run TX-01 migration first (20260828000000_create_clinics_table.js).'
    );
  }
  console.log(`TX-11: Using default clinic "${defaultClinic.name}" (${defaultClinic.id}) for orphan fallback`);

  const [before] = await knex('patient_notes').count('* as count');
  console.log(`  patient_notes rows before: ${before.count}`);

  // Step 1: Add nullable column
  await knex.schema.alterTable('patient_notes', (t) => {
    t.uuid('clinic_id').nullable();
  });

  // Step 2: Backfill via patient_id → patients.clinic_id
  const backfilled = await knex('patient_notes')
    .whereNull('clinic_id')
    .update({
      clinic_id: knex('patients')
        .select('clinic_id')
        .where('patients.id', knex.raw('patient_notes.patient_id'))
        .limit(1),
    });
  console.log(`  backfilled ${backfilled} patient_notes rows via patient_id → patients.clinic_id`);

  // Step 3: Orphan fallback — patient_id pointed to a deleted/missing patient
  const orphans = await knex('patient_notes').whereNull('clinic_id').count('* as count').first();
  if (Number(orphans.count) > 0) {
    console.log(`  WARNING: ${orphans.count} patient_notes rows have no matching patient — assigning to default clinic`);
    await knex('patient_notes')
      .whereNull('clinic_id')
      .update({ clinic_id: defaultClinic.id });
  }

  // Step 4: Verify zero NULLs remain
  const [nullCheck] = await knex('patient_notes').whereNull('clinic_id').count('* as count');
  if (Number(nullCheck.count) > 0) {
    throw new Error(`TX-11: patient_notes backfill failed — ${nullCheck.count} rows still NULL`);
  }

  // Step 5: Data loss check
  const [after] = await knex('patient_notes').count('* as count');
  if (String(before.count) !== String(after.count)) {
    throw new Error(
      `TX-11: DATA LOSS on patient_notes — before=${before.count}, after=${after.count}`
    );
  }

  // Step 6: Make NOT NULL
  await knex.schema.alterTable('patient_notes', (t) => {
    t.uuid('clinic_id').notNullable().alter();
  });

  // Step 7: FK + index
  await knex.schema.alterTable('patient_notes', (t) => {
    t.foreign('clinic_id').references('id').inTable('clinics').onDelete('RESTRICT');
    t.index('clinic_id', 'patient_notes_clinic_id_idx');
  });

  console.log('  ✓ patient_notes.clinic_id: NOT NULL, FK, index added');
  console.log('\n✓ TX-11 complete: clinic_id added to patient_notes (no data loss)');
}

/**
 * @param {import('knex').Knex} knex
 */
export async function down(knex) {
  console.log('TX-11 rollback: Removing clinic_id from patient_notes...');

  await knex.schema.alterTable('patient_notes', (t) => {
    t.dropForeign(['clinic_id']);
    t.dropIndex([], 'patient_notes_clinic_id_idx');
    t.dropColumn('clinic_id');
  });

  console.log('✓ TX-11 rollback complete');
}
