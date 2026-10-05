/**
 * TX-14: Clinic Isolation Tests for inventory_summary_view and payroll_summary_view
 *
 * These views were created before clinic isolation existed and aggregated data
 * across ALL clinics. TX-14 adds clinic_id as a column to both views so that
 * callers can filter per-clinic.
 *
 * What these tests verify:
 *   1. inventory_summary_view exposes a clinic_id column.
 *   2. Filtering inventory_summary_view by clinic_id returns only that clinic's items.
 *   3. Clinic B's inventory items do NOT appear in Clinic A's filtered results.
 *   4. payroll_summary_view exposes a clinic_id column.
 *   5. Filtering payroll_summary_view by clinic_id returns only that clinic's records.
 *   6. Clinic B's payroll records do NOT appear in Clinic A's filtered results.
 *
 * Approach:
 *   Application code queries base tables directly (confirmed: no code references
 *   these views). Tests query the views via the raw DB connection to verify the
 *   DDL fix is correct — the same pattern used in notifications.isolation.test.js
 *   for deleteOlderThan() which also tests at the repository/DB layer directly.
 *
 * Pattern: real clinics seeded in DB, views queried with WHERE clinic_id = $1,
 * results verified for isolation.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../../app.js';
import bcrypt from 'bcrypt';

describe('TX-14: Clinic Isolation — inventory_summary_view and payroll_summary_view', () => {
  let app;
  let db;

  let clinicA;
  let clinicB;

  // Staff seeded per test (needed for payroll_summary_view join)
  let staffA;
  let staffB;

  beforeAll(async () => {
    app = await buildApp();
    db  = app.db;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(async () => {
    // ── Cleanup (FK-aware order) ──────────────────────────────────────────────
    // salary_records → staff; inventory → clinics; users → clinics
    const tx14StaffIds = await db('staff')
      .where('full_name', 'like', 'TX14View%')
      .pluck('id');
    if (tx14StaffIds.length > 0) {
      await db('salary_records').whereIn('staff_id', tx14StaffIds).del();
      await db('staff').whereIn('id', tx14StaffIds).del();
    }
    await db('inventory').where('material_name', 'like', 'TX14View%').del();
    await db('clinics').where('slug', 'like', 'tx14-view-%').del();

    // ── Create two isolated clinics ───────────────────────────────────────────
    [clinicA] = await db('clinics')
      .insert({ name: 'TX14 View Clinic A', slug: 'tx14-view-a' })
      .returning('*');
    [clinicB] = await db('clinics')
      .insert({ name: 'TX14 View Clinic B', slug: 'tx14-view-b' })
      .returning('*');

    // TX-03: Insert subscriptions so attachClinicContext passes the subscription check
    await db('subscriptions').insert([
      { clinic_id: clinicA.id, plan: 'professional', status: 'active', trial_ends_at: null },
      { clinic_id: clinicB.id, plan: 'professional', status: 'active', trial_ends_at: null },
    ]);

    // ── Seed inventory items per clinic ───────────────────────────────────────
    await db('inventory').insert({
      clinic_id:       clinicA.id,
      material_name:   'TX14View Item A1',
      category:        'Consumables',
      quantity:        100,
      unit:            'pcs',
      unit_price:      5.00,
      min_stock_alert: 10,
    });
    await db('inventory').insert({
      clinic_id:       clinicB.id,
      material_name:   'TX14View Item B1',
      category:        'Instruments',
      quantity:        50,
      unit:            'pcs',
      unit_price:      20.00,
      min_stock_alert: 5,
    });

    // ── Seed staff per clinic ─────────────────────────────────────────────────
    [staffA] = await db('staff')
      .insert({
        clinic_id: clinicA.id,
        full_name: 'TX14View Staff A',
        email:     'tx14-view-staff-a@test.local',
        phone:     '+10000014001',
        role:      'doctor',
        status:    'active',
      })
      .returning('*');

    [staffB] = await db('staff')
      .insert({
        clinic_id: clinicB.id,
        full_name: 'TX14View Staff B',
        email:     'tx14-view-staff-b@test.local',
        phone:     '+10000014002',
        role:      'receptionist',
        status:    'active',
      })
      .returning('*');

    // ── Seed salary records per clinic ────────────────────────────────────────
    await db('salary_records').insert({
      clinic_id:   clinicA.id,
      staff_id:    staffA.id,
      base_salary: 5000,
      bonus:       500,
      deductions:  200,
      net_salary:  5300,   // base + bonus - deductions
      month:       9,
      year:        2026,
    });
    await db('salary_records').insert({
      clinic_id:   clinicB.id,
      staff_id:    staffB.id,
      base_salary: 4000,
      bonus:       300,
      deductions:  100,
      net_salary:  4200,   // base + bonus - deductions
      month:       9,
      year:        2026,
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // inventory_summary_view
  // ══════════════════════════════════════════════════════════════════════════

  describe('inventory_summary_view — clinic_id column and isolation', () => {
    it('view exposes a clinic_id column', async () => {
      const rows = await db.raw(
        'SELECT * FROM inventory_summary_view WHERE clinic_id = ? LIMIT 1',
        [clinicA.id]
      );
      // If clinic_id column does not exist this query would throw —
      // reaching this assertion means the column is present
      expect(rows.rows).toBeDefined();
    });

    it('filtering by clinic_id returns only Clinic A items', async () => {
      const rows = await db.raw(
        `SELECT name, clinic_id FROM inventory_summary_view
         WHERE clinic_id = ? AND name LIKE 'TX14View%'`,
        [clinicA.id]
      );
      const names = rows.rows.map((r) => r.name);
      expect(names).toContain('TX14View Item A1');
      expect(names).not.toContain('TX14View Item B1');
    });

    it('🔒 ISOLATION TEST: Clinic B items must NOT appear when filtering by Clinic A id', async () => {
      const rows = await db.raw(
        `SELECT name, clinic_id FROM inventory_summary_view
         WHERE clinic_id = ? AND name LIKE 'TX14View%'`,
        [clinicA.id]
      );
      const clinicIds = rows.rows.map((r) => r.clinic_id);
      // Every returned row must belong to Clinic A
      expect(clinicIds.every((id) => id === clinicA.id)).toBe(true);
      expect(clinicIds).not.toContain(clinicB.id);
    });

    it('🔒 ISOLATION TEST: Clinic A items must NOT appear when filtering by Clinic B id', async () => {
      const rows = await db.raw(
        `SELECT name, clinic_id FROM inventory_summary_view
         WHERE clinic_id = ? AND name LIKE 'TX14View%'`,
        [clinicB.id]
      );
      const names    = rows.rows.map((r) => r.name);
      const clinicIds = rows.rows.map((r) => r.clinic_id);
      expect(names).toContain('TX14View Item B1');
      expect(names).not.toContain('TX14View Item A1');
      expect(clinicIds.every((id) => id === clinicB.id)).toBe(true);
    });

    it('computed columns (stock_value, is_low_stock) are still correct after recreation', async () => {
      const rows = await db.raw(
        `SELECT name, stock_value, is_low_stock
         FROM inventory_summary_view
         WHERE clinic_id = ? AND name = 'TX14View Item A1'`,
        [clinicA.id]
      );
      expect(rows.rows.length).toBe(1);
      const row = rows.rows[0];
      // 100 qty * 5.00 unit_price = 500.00
      expect(Number(row.stock_value)).toBe(500);
      // quantity (100) > min_stock_alert (10) → not low stock
      expect(row.is_low_stock).toBe(false);
    });

    it('unfiltered view still contains rows from both clinics (confirming the view is not pre-filtered)', async () => {
      // The view should NOT have a hard-coded WHERE clinic_id = X —
      // it must expose ALL clinics and let the caller filter.
      // This confirms the view is a proper multi-tenant base, not accidentally scoped.
      const rows = await db.raw(
        `SELECT COUNT(DISTINCT clinic_id) AS distinct_clinics
         FROM inventory_summary_view
         WHERE name LIKE 'TX14View%'`
      );
      expect(Number(rows.rows[0].distinct_clinics)).toBe(2);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // payroll_summary_view
  // ══════════════════════════════════════════════════════════════════════════

  describe('payroll_summary_view — clinic_id column and isolation', () => {
    it('view exposes a clinic_id column', async () => {
      const rows = await db.raw(
        'SELECT * FROM payroll_summary_view WHERE clinic_id = ? LIMIT 1',
        [clinicA.id]
      );
      expect(rows.rows).toBeDefined();
    });

    it('filtering by clinic_id returns only Clinic A payroll records', async () => {
      const rows = await db.raw(
        `SELECT full_name, clinic_id FROM payroll_summary_view
         WHERE clinic_id = ? AND full_name LIKE 'TX14View%'`,
        [clinicA.id]
      );
      const names = rows.rows.map((r) => r.full_name);
      expect(names).toContain('TX14View Staff A');
      expect(names).not.toContain('TX14View Staff B');
    });

    it('🔒 ISOLATION TEST: Clinic B records must NOT appear when filtering by Clinic A id', async () => {
      const rows = await db.raw(
        `SELECT full_name, clinic_id FROM payroll_summary_view
         WHERE clinic_id = ? AND full_name LIKE 'TX14View%'`,
        [clinicA.id]
      );
      const clinicIds = rows.rows.map((r) => r.clinic_id);
      expect(clinicIds.every((id) => id === clinicA.id)).toBe(true);
      expect(clinicIds).not.toContain(clinicB.id);
    });

    it('🔒 ISOLATION TEST: Clinic A records must NOT appear when filtering by Clinic B id', async () => {
      const rows = await db.raw(
        `SELECT full_name, clinic_id FROM payroll_summary_view
         WHERE clinic_id = ? AND full_name LIKE 'TX14View%'`,
        [clinicB.id]
      );
      const names    = rows.rows.map((r) => r.full_name);
      const clinicIds = rows.rows.map((r) => r.clinic_id);
      expect(names).toContain('TX14View Staff B');
      expect(names).not.toContain('TX14View Staff A');
      expect(clinicIds.every((id) => id === clinicB.id)).toBe(true);
    });

    it('computed net_salary is still correct after view recreation', async () => {
      const rows = await db.raw(
        `SELECT full_name, net_salary
         FROM payroll_summary_view
         WHERE clinic_id = ? AND full_name = 'TX14View Staff A'`,
        [clinicA.id]
      );
      expect(rows.rows.length).toBe(1);
      // base_salary (5000) + bonus (500) - deductions (200) = 5300
      expect(Number(rows.rows[0].net_salary)).toBe(5300);
    });

    it('unfiltered view still contains rows from both clinics (view is not pre-filtered)', async () => {
      const rows = await db.raw(
        `SELECT COUNT(DISTINCT clinic_id) AS distinct_clinics
         FROM payroll_summary_view
         WHERE full_name LIKE 'TX14View%'`
      );
      expect(Number(rows.rows[0].distinct_clinics)).toBe(2);
    });
  });
});
