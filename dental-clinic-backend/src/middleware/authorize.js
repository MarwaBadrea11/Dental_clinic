import { errorResponse } from '../utils/response.js';

/**
 * Role → permission set mapping.
 *
 * TX-04: Added ADMIN_SUPER — a platform-level role not scoped to any clinic.
 * ADMIN_SUPER has a dedicated permission scope ('super:*') that is separate
 * from the clinic-level wildcard ('*') held by ADMIN. This lets us write
 * authorizeSuper() as a clean role-check rather than relying on the same
 * wildcard that ADMIN uses, preventing regular ADMINs from accessing
 * admin-super routes.
 *
 * Permission hierarchy:
 *  ADMIN_SUPER  — 'super:*'  (platform management: all clinics, subscriptions)
 *  ADMIN        — '*'        (full access within own clinic)
 *  all others   — explicit permission list scoped to own clinic
 */
export const ROLE_PERMISSIONS = {
  // TX-04: Platform-level super-admin — not scoped to any clinic.
  ADMIN_SUPER: ['super:*'],

  ADMIN: ['*'],
  DENTIST: [
    'dashboard:read',
    'patients:read',
    'patients:update',
    'appointments:read',
    'appointments:update',
    'treatments:*',
    'odontogram:*',
    'attachments:*',
    'invoices:read',
    'staff:read',
  ],
  RECEPTIONIST: [
    'dashboard:read',
    'patients:*',
    'appointments:*',
    'treatments:*',
    'attachments:*',
    'invoices:*',
    'payments:*',
    'finance:read',
    'inventory:read',
    'odontogram:read',
    'odontogram:create',
    'odontogram:update',
    'staff:*',
  ],
  ACCOUNTANT: ['invoices:*', 'payments:*', 'finance:*', 'reports:financial', 'staff:read'],
  STOREKEEPER: ['inventory:*', 'reports:inventory'],
  HR: ['staff:*', 'reports:payroll'],
  // PATIENT: self-service only — can read/book own appointments, read invoices, update own profile
  PATIENT: [
    'appointments:read',
    'appointments:create',
    'invoices:read',
    'patients:update_self',
  ],
};

export function hasPermission(userPermissions, required) {
  if (userPermissions.includes('*')) return true;
  if (userPermissions.includes(required)) return true;
  const [resource] = required.split(':');
  if (resource && userPermissions.includes(`${resource}:*`)) return true;
  return false;
}

/**
 * Clinic-scoped permission guard.
 * ADMIN_SUPER does NOT pass this — 'super:*' does not satisfy '*' or any
 * clinic-level permission. This is intentional: ADMIN_SUPER should only
 * access routes via authorizeSuper(), not clinic-scoped routes.
 *
 * When an ADMIN_SUPER token hits a clinic-scoped route, we return a specific
 * 403 message pointing them to the correct route prefix, rather than a generic
 * "Forbidden" that gives no actionable information.
 */
export function authorize(permission) {
  return async function (request, reply) {
    const user = request.user;

    if (!user) {
      return reply.status(401).send(errorResponse('Unauthorized'));
    }

    // TX-04: ADMIN_SUPER-specific message for clinic-scoped routes
    if (user.role === 'ADMIN_SUPER') {
      return reply.status(403).send(errorResponse(
        'Admin-Super users cannot access clinic-scoped routes. Use /api/v1/admin-super/ instead.',
      ));
    }

    const rolePermissions = ROLE_PERMISSIONS[user.role] ?? [];
    const allPermissions = [...rolePermissions, ...(user.permissions ?? [])];

    if (!hasPermission(allPermissions, permission)) {
      return reply.status(403).send(errorResponse('Forbidden'));
    }
  };
}

/**
 * TX-04: Platform-level guard — ADMIN_SUPER only.
 *
 * Use this on all /api/v1/admin-super/* routes instead of authorize('*').
 * Regular ADMINs cannot pass this check, closing the TX-03 security gap
 * where any ADMIN could modify any clinic's subscription.
 */
export function authorizeSuper() {
  return async function (request, reply) {
    const user = request.user;

    if (!user) {
      return reply.status(401).send(errorResponse('Unauthorized'));
    }

    if (user.role !== 'ADMIN_SUPER') {
      return reply.status(403).send(errorResponse('Forbidden'));
    }
  };
}

export function authorizeOwner(permission, getResourceOwnerId) {
  return async function (request, reply) {
    const user = request.user;

    if (!user) {
      return reply.status(401).send(errorResponse('Unauthorized'));
    }

    const rolePermissions = ROLE_PERMISSIONS[user.role] ?? [];
    const allPermissions = [...rolePermissions, ...(user.permissions ?? [])];

    if (!hasPermission(allPermissions, permission)) {
      return reply.status(403).send(errorResponse('Forbidden'));
    }

    if (user.role === 'ADMIN' || user.role === 'DENTIST' || user.role === 'RECEPTIONIST') {
      return;
    }

    const ownerId = await getResourceOwnerId(request);
    if (ownerId !== user.sub) {
      return reply.status(403).send(errorResponse('Forbidden'));
    }
  };
}
