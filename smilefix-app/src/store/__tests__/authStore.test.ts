/**
 * TX-05 tests — authStore role mapping, clinicId decoding, rehydrate.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useAuthStore } from '../authStore'
import {
  getAccessToken,
  getSavedUser,
  saveTokens,
  saveUser,
} from '@/services/authService'
import type { AuthUser } from '@/services/authService'

// ── JWT forging ───────────────────────────────────────────────────────────────

function b64url(obj: unknown): string {
  return btoa(JSON.stringify(obj))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/** Forged (unsigned) JWT whose payload carries clinic_id + exp. */
function makeJwt(payload: Record<string, unknown>): string {
  return `${b64url({ alg: 'none' })}.${b64url(payload)}.sig`
}

const ALIVE = Math.floor(Date.now() / 1000) + 3600

function authUser(role: string, id = 'u1'): AuthUser {
  return { id, email: `x@y.com`, role, username: 'Test User' }
}

// ── Suite ─────────────────────────────────────────────────────────────────────

describe('TX-05 authStore: roles and clinicId', () => {
  beforeEach(() => {
    localStorage.clear()
    useAuthStore.setState({ user: null, isAuthenticated: false, isLoading: false })
  })

  // ── ADMIN_SUPER mapping ──────────────────────────────────────────────────
  it('maps ADMIN_SUPER to the adminSuper role', () => {
    saveTokens(makeJwt({ clinic_id: null, exp: ALIVE }), 'refresh')
    useAuthStore.getState().syncFromAuthUser(authUser('ADMIN_SUPER'))

    const user = useAuthStore.getState().user
    expect(user?.role).toBe('adminSuper')
  })

  it('maps adminsuper (lowercase, persisted round-trip) to adminSuper', () => {
    saveTokens(makeJwt({ clinic_id: null, exp: ALIVE }), 'refresh')
    useAuthStore.getState().syncFromAuthUser(authUser('adminsuper'))
    expect(useAuthStore.getState().user?.role).toBe('adminSuper')
  })

  it('maps ADMINSUPER (upper-cased via setUser persist) to adminSuper', () => {
    saveTokens(makeJwt({ clinic_id: null, exp: ALIVE }), 'refresh')
    useAuthStore.getState().syncFromAuthUser(authUser('ADMINSUPER'))
    expect(useAuthStore.getState().user?.role).toBe('adminSuper')
  })

  it('maps ADMIN / DENTIST / RECEPTIONIST to their roles', () => {
    saveTokens(makeJwt({ clinic_id: 'c1', exp: ALIVE }), 'refresh')
    useAuthStore.getState().syncFromAuthUser(authUser('ADMIN'))
    expect(useAuthStore.getState().user?.role).toBe('admin')

    useAuthStore.getState().syncFromAuthUser(authUser('DENTIST'))
    expect(useAuthStore.getState().user?.role).toBe('doctor')

    useAuthStore.getState().syncFromAuthUser(authUser('RECEPTIONIST'))
    expect(useAuthStore.getState().user?.role).toBe('receptionist')
  })

  // ── Unknown role → force logout, NOT receptionist ─────────────────────────
  it('unknown role is NOT mapped to receptionist and is not persisted', () => {
    saveTokens(makeJwt({ clinic_id: 'c1', exp: ALIVE }), 'refresh')
    expect(() =>
      useAuthStore.getState().syncFromAuthUser(authUser('WIZARD')),
    ).toThrow(/unknown role/i)

    const state = useAuthStore.getState()
    expect(state.user).toBeNull()
    expect(state.isAuthenticated).toBe(false)
    // Nothing persisted; tokens cleared (forced logout)
    expect(getSavedUser()).toBeNull()
    expect(getAccessToken()).toBeNull()
  })

  // ── clinicId decoding ─────────────────────────────────────────────────────
  it('decodes clinicId from the JWT payload', () => {
    saveTokens(makeJwt({ clinic_id: 'clinic-uuid-123', exp: ALIVE }), 'refresh')
    useAuthStore.getState().syncFromAuthUser(authUser('ADMIN'))
    expect(useAuthStore.getState().user?.clinicId).toBe('clinic-uuid-123')
  })

  it('clinicId is null for ADMIN_SUPER (null claim in JWT)', () => {
    saveTokens(makeJwt({ clinic_id: null, exp: ALIVE }), 'refresh')
    useAuthStore.getState().syncFromAuthUser(authUser('ADMIN_SUPER'))
    expect(useAuthStore.getState().user?.clinicId).toBeNull()
  })

  // ── Rehydrate (page refresh) ─────────────────────────────────────────────
  it('rehydrate restores an adminSuper (with null clinicId) after refresh', async () => {
    const token = makeJwt({ clinic_id: null, exp: ALIVE })
    saveTokens(token, 'refresh')

    // Simulate a persisted user from the previous session
    saveUser({
      id: 'u1', email: 'x@y.com', role: 'ADMINSUPER',
      username: 'Super Ops', name: 'Super Ops', clinicId: null,
    } as never)

    // Mock GET /auth/me
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          success: true,
          data: { id: 'u1', email: 'x@y.com', role: 'ADMIN_SUPER', username: 'Super Ops' },
        }),
      }),
    ) as unknown as typeof fetch

    await useAuthStore.getState().rehydrate()

    const state = useAuthStore.getState()
    expect(state.isAuthenticated).toBe(true)
    expect(state.user?.role).toBe('adminSuper')
    expect(state.user?.clinicId).toBeNull()
  })

  it('rehydrate restores a clinic user with clinicId intact', async () => {
    saveTokens(makeJwt({ clinic_id: 'clinic-uuid-456', exp: ALIVE }), 'refresh')

    globalThis.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          success: true,
          data: { id: 'u2', email: 'a@b.com', role: 'ADMIN', username: 'Clinic Admin' },
        }),
      }),
    ) as unknown as typeof fetch

    await useAuthStore.getState().rehydrate()

    const state = useAuthStore.getState()
    expect(state.isAuthenticated).toBe(true)
    expect(state.user?.role).toBe('admin')
    expect(state.user?.clinicId).toBe('clinic-uuid-456')
  })
})
