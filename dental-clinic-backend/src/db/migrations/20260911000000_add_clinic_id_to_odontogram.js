/**
 * TX-09: Add clinic_id to odontogram and odontogram_history tables
 *
 * PATTERN: nullable → backfill → NOT NULL → FK RESTRICT → index
 * (Consistent with TX-01/03/04/06/07/08 pattern)
 *
 * BACKFILL STRATEGY:
 *   Both tables are directly linked to patients via patient_id.
 *   We derive clinic_id by joining to patients.clinic_id — this is the
 *   semantically correct source: a dental chart belongs to whichever clinic
 *   the patient belongs to.
 *   No hardcoded default clinic is used for the primary backfill.
 *   Any orphaned rows (patient not found) fall back to the default clinic
 *   so the NOT NULL constraint can be applied safely.
 *
 * TWO TABLES in one migration:
 *   1. odontogram          (one row per patient — the current chart state)
 *   2. odontogram_history  (append-only audit trail, also keyed by patient_id)
 *
 * @param {import('knex').Knex} knex
 */
export async function up(knex) {
  console.log('TX-09: Adding clinic_id to odontogram and odontogram_history...');

  // ── Resolve default clinic (fallback for orphaned rows only) ───────────────
  const defaultClinic = await knex('clinics')
    .where({ slug: 'smilefix-main-clinic' })
    .first('id', 'name');

  if (!defaultClinic) {
    throw new Error(
      'TX-09: Default clinic "smilefix-main-clinic" not found. ' +
      'Run TX-01 migration first (20260828000000_create_clinics_table.js).'
    );
  }
  console.log(`TX-09: Using default clinic "${defaultClinic.name}" (${defaultClinic.id}) for orphan fallback`);

  // ════════════════════════════════════════════════════════════════════════════
  // TABLE 1: odontogram
  // ════════════════════════════════════════════════════════════════════════════
  console.log('\nTX-09 [1/2]: Migrating odontogram table...');

  const [odontoBefore] = await knex('odontogram').count('* as count');
  console.log(`  odontogram rows before: ${odontoBefore.count}`);

  await knex.schema.alterTable('odontogram', (t) => {
    t.uuid('clinic_id').nullable();
  });

  // Backfill: derive clinic_id from the patient the chart belongs to
  const odontoBackfilled = await knex('odontogram')
    .whereNull('clinic_id')
    .update({
      clinic_id: knex('patients')
        .select('clinic_id')
        .where('patients.id', knex.raw('odontogram.patient_id'))
        .limit(1),
    });
  console.log(`  backfilled ${odontoBackfilled} odontogram rows via patient_id → patients.clinic_id`);

  // Orphan fallback: rows whose patient_id has no matching patient record
  const odontoOrphans = await knex('odontogram').whereNull('clinic_id').count('* as count').first();
  if (Number(odontoOrphans.count) > 0) {
    console.log(`  WARNING: ${odontoOrphans.count} odontogram rows have no matching patient — assigning to default clinic`);
    await knex('odontogram')
      .whereNull('clinic_id')
      .update({ clinic_id: defaultClinic.id });
  }

  const [odontoNullCheck] = await knex('odontogram').whereNull('clinic_id').count('* as count');
  if (Number(odontoNullCheck.count) > 0) {
    throw new Error(`TX-09: odontogram backfill failed — ${odontoNullCheck.count} rows still NULL`);
  }

  const [odontoAfter] = await knex('odontogram').count('* as count');
  if (String(odontoBefore.count) !== String(odontoAfter.count)) {
    throw new Error(
      `TX-09: DATA LOSS on odontogram — before=${odontoBefore.count}, after=${odontoAfter.count}`
    );
  }

  await knex.schema.alterTable('odontogram', (t) => {
    t.uuid('clinic_id').notNullable().alter();
  });
  await knex.schema.alterTable('odontogram', (t) => {
    t.foreign('clinic_id').references('id').inTable('clinics').onDelete('RESTRICT');
    t.index('clinic_id', 'odontogram_clinic_id_idx');
  });
  console.log('  ✓ odontogram.clinic_id: NOT NULL, FK, index added');

  // ════════════════════════════════════════════════════════════════════════════
  // TABLE 2: odontogram_history
  // ════════════════════════════════════════════════════════════════════════════
  console.log('\nTX-09 [2/2]: Migrating odontogram_history table...');

  const [histBefore] = await knex('odontogram_history').count('* as count');
  console.log(`  odontogram_history rows before: ${histBefore.count}`);

  await knex.schema.alterTable('odontogram_history', (t) => {
    t.uuid('clinic_id').nullable();
  });

  // Backfill: same strategy — derive from patients.clinic_id via patient_id
  const histBackfilled = await knex('odontogram_history')
    .whereNull('clinic_id')
    .update({
      clinic_id: knex('patients')
        .select('clinic_id')
        .where('patients.id', knex.raw('odontogram_history.patient_id'))
        .limit(1),
    });
  console.log(`  backfilled ${histBackfilled} odontogram_history rows via patient_id → patients.clinic_id`);

  // Orphan fallback
  const histOrphans = await knex('odontogram_history').whereNull('clinic_id').count('* as count').first();
  if (Number(histOrphans.count) > 0) {
    console.log(`  WARNING: ${histOrphans.count} odontogram_history rows have no matching patient — assigning to default clinic`);
    await knex('odontogram_history')
      .whereNull('clinic_id')
      .update({ clinic_id: defaultClinic.id });
  }

  const [histNullCheck] = await knex('odontogram_history').whereNull('clinic_id').count('* as count');
  if (Number(histNullCheck.count) > 0) {
    throw new Error(`TX-09: odontogram_history backfill failed — ${histNullCheck.count} rows still NULL`);
  }

  const [histAfter] = await knex('odontogram_history').count('* as count');
  if (String(histBefore.count) !== String(histAfter.count)) {
    throw new Error(
      `TX-09: DATA LOSS on odontogram_history — before=${histBefore.count}, after=${histAfter.count}`
    );
  }

  await knex.schema.alterTable('odontogram_history', (t) => {
    t.uuid('clinic_id').notNullable().alter();
  });
  await knex.schema.alterTable('odontogram_history', (t) => {
    t.foreign('clinic_id').references('id').inTable('clinics').onDelete('RESTRICT');
    t.index('clinic_id', 'odontogram_history_clinic_id_idx');
  });
  console.log('  ✓ odontogram_history.clinic_id: NOT NULL, FK, index added');

  console.log('\n✓ TX-09 complete: clinic_id added to odontogram and odontogram_history (no data loss)');
}

/**
 * @param {import('knex').Knex} knex
 */
export async function down(knex) {
  console.log('TX-09 rollback: Removing clinic_id from odontogram_history, odontogram...');

  await knex.schema.alterTable('odontogram_history', (t) => {
    t.dropForeign(['clinic_id']);
    t.dropIndex([], 'odontogram_history_clinic_id_idx');
    t.dropColumn('clinic_id');
  });

  await knex.schema.alterTable('odontogram', (t) => {
    t.dropForeign(['clinic_id']);
    t.dropIndex([], 'odontogram_clinic_id_idx');
    t.dropColumn('clinic_id');
  });

  console.log('✓ TX-09 rollback complete');
}
