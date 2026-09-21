/**
 * TX-12: Add clinic_id to medical_images table
 *
 * PATTERN: nullable → backfill → NOT NULL → FK RESTRICT → index
 * (Consistent with TX-01/03/04/06/07/08/09/10/11 pattern)
 *
 * BACKFILL STRATEGY:
 *   medical_images is directly linked to patients via patient_id.
 *   We derive clinic_id by joining to patients.clinic_id — semantically
 *   correct: a medical image belongs to whichever clinic the patient belongs to.
 *   Any orphaned rows (patient deleted / missing) fall back to the default clinic
 *   so the NOT NULL constraint can be applied safely.
 *
 * @param {import('knex').Knex} knex
 */
export async function up(knex) {
  console.log('TX-12: Adding clinic_id to medical_images...');

  // ── Resolve default clinic (fallback for orphaned rows only) ───────────────
  const defaultClinic = await knex('clinics')
    .where({ slug: 'smilefix-main-clinic' })
    .first('id', 'name');

  if (!defaultClinic) {
    throw new Error(
      'TX-12: Default clinic "smilefix-main-clinic" not found. ' +
      'Run TX-01 migration first (20260828000000_create_clinics_table.js).'
    );
  }
  console.log(`TX-12: Using default clinic "${defaultClinic.name}" (${defaultClinic.id}) for orphan fallback`);

  const [before] = await knex('medical_images').count('* as count');
  console.log(`  medical_images rows before: ${before.count}`);

  // Step 1: Add nullable column
  await knex.schema.alterTable('medical_images', (t) => {
    t.uuid('clinic_id').nullable();
  });

  // Step 2: Backfill via patient_id → patients.clinic_id
  const backfilled = await knex('medical_images')
    .whereNull('clinic_id')
    .update({
      clinic_id: knex('patients')
        .select('clinic_id')
        .where('patients.id', knex.raw('medical_images.patient_id'))
        .limit(1),
    });
  console.log(`  backfilled ${backfilled} medical_images rows via patient_id → patients.clinic_id`);

  // Step 3: Orphan fallback — patient_id pointed to a deleted/missing patient
  const orphans = await knex('medical_images').whereNull('clinic_id').count('* as count').first();
  if (Number(orphans.count) > 0) {
    console.log(`  WARNING: ${orphans.count} medical_images rows have no matching patient — assigning to default clinic`);
    await knex('medical_images')
      .whereNull('clinic_id')
      .update({ clinic_id: defaultClinic.id });
  }

  // Step 4: Verify zero NULLs remain
  const [nullCheck] = await knex('medical_images').whereNull('clinic_id').count('* as count');
  if (Number(nullCheck.count) > 0) {
    throw new Error(`TX-12: medical_images backfill failed — ${nullCheck.count} rows still NULL`);
  }

  // Step 5: Data loss check
  const [after] = await knex('medical_images').count('* as count');
  if (String(before.count) !== String(after.count)) {
    throw new Error(
      `TX-12: DATA LOSS on medical_images — before=${before.count}, after=${after.count}`
    );
  }

  // Step 6: Make NOT NULL
  await knex.schema.alterTable('medical_images', (t) => {
    t.uuid('clinic_id').notNullable().alter();
  });

  // Step 7: FK + index
  await knex.schema.alterTable('medical_images', (t) => {
    t.foreign('clinic_id').references('id').inTable('clinics').onDelete('RESTRICT');
    t.index('clinic_id', 'medical_images_clinic_id_idx');
  });

  console.log('  ✓ medical_images.clinic_id: NOT NULL, FK, index added');
  console.log('\n✓ TX-12 complete: clinic_id added to medical_images (no data loss)');
}

/**
 * @param {import('knex').Knex} knex
 */
export async function down(knex) {
  console.log('TX-12 rollback: Removing clinic_id from medical_images...');

  await knex.schema.alterTable('medical_images', (t) => {
    t.dropForeign(['clinic_id']);
    t.dropIndex([], 'medical_images_clinic_id_idx');
    t.dropColumn('clinic_id');
  });

  console.log('✓ TX-12 rollback complete');
}
