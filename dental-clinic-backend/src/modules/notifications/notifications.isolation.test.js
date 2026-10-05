/**
 * TX-10: Clinic Isolation Tests for Notifications Module
 *
 * Proves that notifications are scoped to the requesting clinic:
 *   - A user from Clinic B cannot list, read, mark, or delete notifications
 *     that belong to Clinic A.
 *   - Notifications created via the API are stamped with the requesting
 *     clinic's id — never another clinic's.
 *   - deleteOlderThan() for Clinic A DOES NOT delete Clinic B's old
 *     notifications (the active bug fixed in TX-10).
 *
 * Pattern: identical to TX-09 (odontogram.isolation.test.js) and TX-08
 * (staff.isolation.test.js) — real clinics, real JWT login, real HTTP.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../../app.js';
import bcrypt from 'bcrypt';
import { NotificationsRepository } from './notifications.repository.js';

describe('TX-10: Clinic Isolation — Notifications Module', () => {
  let app;
  let db;

  let clinicA;
  let clinicB;
  let userA;
  let userB;
  let tokenA;
  let tokenB;

  beforeAll(async () => {
    app = await buildApp();
    db  = app.db;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(async () => {
    // ── Cleanup (FK-aware order) ──────────────────────────────────────────────
    // notifications reference users → clinics
    await db('notifications').where('type', 'TX10_TEST').del();
    await db('users').where('email', 'like', 'tx10-notif-%').del();
    await db('clinics').where('slug', 'like', 'tx10-notif-%').del();

    // ── Create two isolated clinics ───────────────────────────────────────────
    [clinicA] = await db('clinics')
      .insert({ name: 'TX10 Notif Clinic A', slug: 'tx10-notif-a' })
      .returning('*');
    [clinicB] = await db('clinics')
      .insert({ name: 'TX10 Notif Clinic B', slug: 'tx10-notif-b' })
      .returning('*');

    // TX-03: Insert subscriptions so attachClinicContext passes the subscription check
    await db('subscriptions').insert([
      { clinic_id: clinicA.id, plan: 'professional', status: 'active', trial_ends_at: null },
      { clinic_id: clinicB.id, plan: 'professional', status: 'active', trial_ends_at: null },
    ]);

    const password_hash = await bcrypt.hash('password123', 12);

    // One ADMIN user per clinic (ADMIN has notifications:write permission)
    [userA] = await db('users')
      .insert({
        username:  'tx10-notif-admin-a',
        email:     'tx10-notif-admin-a@test.local',
        password_hash,
        role:      'ADMIN',
        clinic_id: clinicA.id,
        is_active: true,
      })
      .returning('*');

    [userB] = await db('users')
      .insert({
        username:  'tx10-notif-admin-b',
        email:     'tx10-notif-admin-b@test.local',
        password_hash,
        role:      'ADMIN',
        clinic_id: clinicB.id,
        is_active: true,
      })
      .returning('*');

    // ── Login to get real JWTs ────────────────────────────────────────────────
    const loginA = await app.inject({
      method:  'POST',
      url:     '/api/v1/auth/login',
      payload: { email: 'tx10-notif-admin-a@test.local', password: 'password123' },
    });
    tokenA = JSON.parse(loginA.body).data.accessToken;

    const loginB = await app.inject({
      method:  'POST',
      url:     '/api/v1/auth/login',
      payload: { email: 'tx10-notif-admin-b@test.local', password: 'password123' },
    });
    tokenB = JSON.parse(loginB.body).data.accessToken;
  });

  // ── Helper: seed a notification directly via DB ───────────────────────────
  async function seedNotification(clinicId, userId, overrides = {}) {
    const [row] = await db('notifications')
      .insert({
        clinic_id: clinicId,
        user_id:   userId,
        type:      'TX10_TEST',
        severity:  'info',
        title:     'TX10 Test Notification',
        message:   'Isolation test notification',
        is_read:   false,
        ...overrides,
      })
      .returning('*');
    return row;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // GET / — list notifications
  // ══════════════════════════════════════════════════════════════════════════

  describe('GET /api/v1/notifications (List)', () => {
    it('should return ONLY Clinic A notifications when authenticated as Clinic A', async () => {
      const notifA = await seedNotification(clinicA.id, userA.id);
      const notifB = await seedNotification(clinicB.id, userB.id);

      const res = await app.inject({
        method:  'GET',
        url:     '/api/v1/notifications',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.notifications.map((n) => n.id);
      expect(ids).toContain(notifA.id);
      expect(ids).not.toContain(notifB.id);
    });

    it('should return ONLY Clinic B notifications when authenticated as Clinic B', async () => {
      const notifA = await seedNotification(clinicA.id, userA.id);
      const notifB = await seedNotification(clinicB.id, userB.id);

      const res = await app.inject({
        method:  'GET',
        url:     '/api/v1/notifications',
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.notifications.map((n) => n.id);
      expect(ids).toContain(notifB.id);
      expect(ids).not.toContain(notifA.id);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // GET /unread-count
  // ══════════════════════════════════════════════════════════════════════════

  describe('GET /api/v1/notifications/unread-count', () => {
    it('should count ONLY unread notifications belonging to the requesting clinic', async () => {
      // 2 unread for A, 5 unread for B
      for (let i = 0; i < 2; i++) await seedNotification(clinicA.id, userA.id);
      for (let i = 0; i < 5; i++) await seedNotification(clinicB.id, userB.id);

      const resA = await app.inject({
        method:  'GET',
        url:     '/api/v1/notifications/unread-count',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(resA.statusCode).toBe(200);
      expect(JSON.parse(resA.body).data.unreadCount).toBe(2);

      const resB = await app.inject({
        method:  'GET',
        url:     '/api/v1/notifications/unread-count',
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(resB.statusCode).toBe(200);
      expect(JSON.parse(resB.body).data.unreadCount).toBe(5);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // POST / — create notification
  // ══════════════════════════════════════════════════════════════════════════

  describe('POST /api/v1/notifications (Create)', () => {
    it('should stamp the created notification with the requesting clinic id', async () => {
      const res = await app.inject({
        method:  'POST',
        url:     '/api/v1/notifications',
        headers: { Authorization: `Bearer ${tokenA}` },
        payload: {
          userId:   userA.id,
          type:     'system',
          severity: 'info',
          title:    'TX10 Created Notification',
          message:  'Isolation create test',
        },
      });
      expect(res.statusCode).toBe(201);
      const created = JSON.parse(res.body).data;

      // Verify clinic_id in DB (the API response uses camelCase and omits clinic_id)
      const row = await db('notifications').where({ id: created.id }).first();
      expect(row).toBeDefined();
      expect(row.clinic_id).toBe(clinicA.id);
      expect(row.clinic_id).not.toBe(clinicB.id);

      // Cleanup
      await db('notifications').where({ id: created.id }).del();
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // PATCH /:id/read — mark single as read
  // ══════════════════════════════════════════════════════════════════════════

  describe('PATCH /api/v1/notifications/:id/read (Mark read)', () => {
    it('should mark a notification as read when from the SAME clinic', async () => {
      const notif = await seedNotification(clinicA.id, userA.id);

      const res = await app.inject({
        method:  'PATCH',
        url:     `/api/v1/notifications/${notif.id}/read`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
    });

    it('🔒 ISOLATION TEST: Clinic B cannot mark Clinic A notification as read', async () => {
      const notifA = await seedNotification(clinicA.id, userA.id);

      const res = await app.inject({
        method:  'PATCH',
        url:     `/api/v1/notifications/${notifA.id}/read`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      // markRead returns 0 rows updated → service throws NotFoundError → 404
      expect(res.statusCode).toBe(404);

      // Verify the notification is still unread in Clinic A
      const row = await db('notifications').where({ id: notifA.id }).first();
      expect(row.is_read).toBe(false);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // PATCH /read-all — mark all as read
  // ══════════════════════════════════════════════════════════════════════════

  describe('PATCH /api/v1/notifications/read-all (Mark all read)', () => {
    it('🔒 ISOLATION TEST: mark-all-read for Clinic A must NOT affect Clinic B notifications', async () => {
      const notifA = await seedNotification(clinicA.id, userA.id);
      const notifB = await seedNotification(clinicB.id, userB.id);

      const res = await app.inject({
        method:  'PATCH',
        url:     '/api/v1/notifications/read-all',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);

      // Clinic A notification should be read
      const rowA = await db('notifications').where({ id: notifA.id }).first();
      expect(rowA.is_read).toBe(true);

      // Clinic B notification must remain unread
      const rowB = await db('notifications').where({ id: notifB.id }).first();
      expect(rowB.is_read).toBe(false);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // DELETE /:id
  // ══════════════════════════════════════════════════════════════════════════

  describe('DELETE /api/v1/notifications/:id (Delete)', () => {
    it('should delete a notification from the SAME clinic', async () => {
      const notif = await seedNotification(clinicA.id, userA.id);

      const res = await app.inject({
        method:  'DELETE',
        url:     `/api/v1/notifications/${notif.id}`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(204);

      const row = await db('notifications').where({ id: notif.id }).first();
      expect(row).toBeUndefined();
    });

    it('🔒 ISOLATION TEST: Clinic B cannot delete Clinic A notification by ID', async () => {
      const notifA = await seedNotification(clinicA.id, userA.id);

      const res = await app.inject({
        method:  'DELETE',
        url:     `/api/v1/notifications/${notifA.id}`,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      // delete returns 0 rows → service throws NotFoundError → 404
      expect(res.statusCode).toBe(404);

      // Notification must still exist
      const row = await db('notifications').where({ id: notifA.id }).first();
      expect(row).toBeDefined();
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // deleteOlderThan() — the critical bug fixed in TX-10
  // ══════════════════════════════════════════════════════════════════════════

  describe('deleteOlderThan() — cross-clinic deletion bug (TX-10 fix)', () => {
    it('🔒 BUG FIX TEST: deleteOlderThan() for Clinic A must NOT delete Clinic B old notifications', async () => {
      // Seed an old notification for Clinic A (older than 30 days)
      const [oldNotifA] = await db('notifications')
        .insert({
          clinic_id:  clinicA.id,
          user_id:    userA.id,
          type:       'TX10_TEST',
          severity:   'info',
          title:      'TX10 Old Notification Clinic A',
          message:    'This is old and should be deleted for Clinic A',
          is_read:    true,
          created_at: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000), // 31 days ago
        })
        .returning('*');

      // Seed an old notification for Clinic B (also older than 30 days)
      const [oldNotifB] = await db('notifications')
        .insert({
          clinic_id:  clinicB.id,
          user_id:    userB.id,
          type:       'TX10_TEST',
          severity:   'info',
          title:      'TX10 Old Notification Clinic B',
          message:    'This is old but must NOT be deleted when running for Clinic A',
          is_read:    true,
          created_at: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000), // 31 days ago
        })
        .returning('*');

      // Run deleteOlderThan scoped to Clinic A only
      const repoA = new NotificationsRepository(db, clinicA.id);
      const deletedCount = await repoA.deleteOlderThan(30);

      // Clinic A's old notification should be gone
      expect(deletedCount).toBeGreaterThanOrEqual(1);
      const rowA = await db('notifications').where({ id: oldNotifA.id }).first();
      expect(rowA).toBeUndefined();

      // Clinic B's old notification must still exist — this is the bug fix
      const rowB = await db('notifications').where({ id: oldNotifB.id }).first();
      expect(rowB).toBeDefined();

      // Cleanup Clinic B's old notification (not cleaned by deleteOlderThan)
      await db('notifications').where({ id: oldNotifB.id }).del();
    });

    it('deleteOlderThan() only deletes notifications older than the given threshold', async () => {
      // Seed a recent notification for Clinic A (should NOT be deleted)
      const recentNotif = await seedNotification(clinicA.id, userA.id);

      // Seed an old notification for Clinic A (should be deleted)
      const [oldNotif] = await db('notifications')
        .insert({
          clinic_id:  clinicA.id,
          user_id:    userA.id,
          type:       'TX10_TEST',
          severity:   'info',
          title:      'TX10 Old Notification',
          message:    'Old enough to be purged',
          is_read:    true,
          created_at: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
        })
        .returning('*');

      const repoA = new NotificationsRepository(db, clinicA.id);
      await repoA.deleteOlderThan(30);

      // Old one deleted
      const oldRow = await db('notifications').where({ id: oldNotif.id }).first();
      expect(oldRow).toBeUndefined();

      // Recent one still exists
      const recentRow = await db('notifications').where({ id: recentNotif.id }).first();
      expect(recentRow).toBeDefined();
    });
  });
});
