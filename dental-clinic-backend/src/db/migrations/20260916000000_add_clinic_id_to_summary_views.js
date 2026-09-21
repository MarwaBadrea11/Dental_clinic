/**
 * TX-14: Add clinic_id scoping to inventory_summary_view and payroll_summary_view
 *
 * CONTEXT:
 *   Both views were created in 20260603000000_reports_reconciliation.js BEFORE
 *   clinic isolation was added to inventory (TX-07) and staff/salary_records (TX-08).
 *   As a result they aggregate data across ALL clinics with no scoping, even though
 *   their source tables now have clinic_id.
 *
 * APPROACH:
 *   Views cannot be altered in place (PostgreSQL requires DROP + CREATE to change
 *   column list). We DROP the old definitions and CREATE OR REPLACE with:
 *     - clinic_id exposed as a column so callers can WHERE-filter on it
 *     - identical aggregation and column aliases to preserve backward compatibility
 *
 *   No application code currently queries these views (confirmed by full codebase
 *   search — they exist as pre-built "dashboard shortcuts" for future use). The
 *   fix is therefore purely a DDL correctness change with no Knex-layer updates.
 *
 * USAGE PATTERN for callers (present and future):
 *   SELECT * FROM inventory_summary_view WHERE clinic_id = $1
 *   SELECT * FROM payroll_summary_view   WHERE clinic_id = $1 AND year = $2 AND month = $3
 *
 * @param {import('knex').Knex} knex
 */
export async function up(knex) {
  console.log('TX-14: Recreating inventory_summary_view and payroll_summary_view with clinic_id scoping...');

  // ── 1. inventory_summary_view ──────────────────────────────────────────────
  // PostgreSQL CREATE OR REPLACE VIEW cannot change the column list of an existing
  // view. We must DROP the old definition first, then CREATE the new one.
  // Adds clinic_id as the first column so queries can filter by clinic.
  // All existing computed columns (stock_value, is_low_stock, etc.) are preserved.
  await knex.raw('DROP VIEW IF EXISTS inventory_summary_view');
  await knex.raw(`
    CREATE VIEW inventory_summary_view AS
    SELECT
      id,
      clinic_id,                                      -- TX-14: exposed for per-clinic filtering
      material_name                                   AS name,
      category,
      quantity,
      unit,
      min_stock_alert                                 AS reorder_level,
      unit_price                                      AS unit_cost,
      expiry_date,
      supplier_info,
      (quantity * unit_price)::float                  AS stock_value,
      (quantity <= min_stock_alert)                   AS is_low_stock,
      (quantity = 0)                                  AS is_out_of_stock,
      (expiry_date IS NOT NULL AND expiry_date < CURRENT_DATE) AS is_expired,
      (
        expiry_date IS NOT NULL
        AND expiry_date >= CURRENT_DATE
        AND expiry_date <= CURRENT_DATE + INTERVAL '30 days'
      )                                               AS is_near_expiry,
      deleted_at,
      created_at,
      updated_at
    FROM inventory
    WHERE deleted_at IS NULL
  `);
  console.log('  ✓ inventory_summary_view recreated with clinic_id column');

  // ── 2. payroll_summary_view ────────────────────────────────────────────────
  // Same approach: DROP first, then CREATE with clinic_id added.
  // Adds clinic_id (from salary_records, which is the authoritative source after
  // TX-08) so queries can filter by clinic. The staff join is kept identical.
  await knex.raw('DROP VIEW IF EXISTS payroll_summary_view');
  await knex.raw(`
    CREATE VIEW payroll_summary_view AS
    SELECT
      sr.id,
      sr.clinic_id,                                   -- TX-14: exposed for per-clinic filtering
      sr.staff_id,
      s.full_name,
      s.email,
      s.role,
      s.status                                        AS staff_status,
      sr.base_salary,
      sr.bonus                                        AS bonuses,
      sr.deductions,
      (sr.base_salary + sr.bonus - sr.deductions)::float AS net_salary,
      sr.month,
      sr.year,
      sr.notes,
      sr.created_at
    FROM salary_records sr
    JOIN staff s ON sr.staff_id = s.id
    WHERE s.deleted_at IS NULL
  `);
  console.log('  ✓ payroll_summary_view recreated with clinic_id column');

  console.log('\n✓ TX-14 complete: both summary views now expose clinic_id for per-clinic filtering');
}

/**
 * @param {import('knex').Knex} knex
 */
export async function down(knex) {
  console.log('TX-14 rollback: Restoring views to pre-clinic-scoping definitions...');

  // Restore inventory_summary_view without clinic_id (original definition)
  await knex.raw('DROP VIEW IF EXISTS inventory_summary_view');
  await knex.raw(`
    CREATE VIEW inventory_summary_view AS
    SELECT
      id,
      material_name                                   AS name,
      category,
      quantity,
      unit,
      min_stock_alert                                 AS reorder_level,
      unit_price                                      AS unit_cost,
      expiry_date,
      supplier_info,
      (quantity * unit_price)::float                  AS stock_value,
      (quantity <= min_stock_alert)                   AS is_low_stock,
      (quantity = 0)                                  AS is_out_of_stock,
      (expiry_date IS NOT NULL AND expiry_date < CURRENT_DATE) AS is_expired,
      (
        expiry_date IS NOT NULL
        AND expiry_date >= CURRENT_DATE
        AND expiry_date <= CURRENT_DATE + INTERVAL '30 days'
      )                                               AS is_near_expiry,
      deleted_at,
      created_at,
      updated_at
    FROM inventory
    WHERE deleted_at IS NULL
  `);

  // Restore payroll_summary_view without clinic_id (original definition)
  await knex.raw('DROP VIEW IF EXISTS payroll_summary_view');
  await knex.raw(`
    CREATE VIEW payroll_summary_view AS
    SELECT
      sr.id,
      sr.staff_id,
      s.full_name,
      s.email,
      s.role,
      s.status                                        AS staff_status,
      sr.base_salary,
      sr.bonus                                        AS bonuses,
      sr.deductions,
      (sr.base_salary + sr.bonus - sr.deductions)::float AS net_salary,
      sr.month,
      sr.year,
      sr.notes,
      sr.created_at
    FROM salary_records sr
    JOIN staff s ON sr.staff_id = s.id
    WHERE s.deleted_at IS NULL
  `);

  console.log('✓ TX-14 rollback complete');
}
