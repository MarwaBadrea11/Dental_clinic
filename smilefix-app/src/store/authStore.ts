import { create } from 'zustand'
import type { User } from '@/types'
import {
  logout as apiLogout,
  getAccessToken,
  getRefreshToken,
  getSavedUser,
  saveTokens,
  clearTokens,
  clearUser,
  saveUser,
  fetchMe,
  resolveMediaUrl,
  persistAuthUser,
  type AuthUser,
} from '@/services/authService'
import { API_BASE } from '@/services/apiConfig'

interface AuthState {
  user: User | null
  isAuthenticated: boolean
  isLoading: boolean

  setUser: (user: User) => void
  syncFromAuthUser: (authUser: AuthUser) => void
  logout: () => Promise<void>
  forceLogout: () => void
  setLoading: (loading: boolean) => void
  /** Call once on app boot to silently restore session via refresh token. */
  rehydrate: () => Promise<void>
}

function mapRole(role: string): User['role'] {
  // Normalise: case-insensitive, ignore underscores ('ADMIN_SUPER' ≡ 'adminsuper')
  const r = (role ?? '').toLowerCase().replace(/_/g, '')
  if (r === 'admin')       return 'admin'
  if (r === 'adminsuper') return 'adminSuper'
  if (r === 'dentist' || r === 'doctor') return 'doctor'
  if (r === 'nurse')       return 'nurse'
  if (r === 'receptionist' || r === 'accountant' || r === 'storekeeper' || r === 'hr') {
    // Clinic-scoped staff roles that exist in the backend.
    // Receptionist is the closest front-end role for access-control purposes;
    // finer-grained role permissions are future work.
    return 'receptionist'
  }
  // Unknown role — return null sentinel so callers can force-logout instead of
  // granting accidental receptionist access.
  return null as unknown as User['role']
}

/** Decode the clinic_id claim directly from a JWT payload (no signature check). */
function decodeClinicId(token: string | null): string | null {
  if (!token) return null
  try {
    const payload = JSON.parse(atob(token.split('.')[1]))
    return (payload.clinic_id as string) ?? null
  } catch {
    return null
  }
}

function buildUser(saved: ReturnType<typeof getSavedUser>): User | null {
  if (!saved) return null
  const role = mapRole(saved.role)
  if (!role) return null  // unknown role — do not restore; force fresh login
  return {
    id: saved.id,
    name: saved.name ?? saved.username ?? saved.email,
    email: saved.email,
    role,
    clinicId: saved.clinicId ?? null,
    specialty: saved.specialty ?? undefined,
    phone: saved.phone ?? undefined,
    bio: saved.bio ?? undefined,
    avatar: saved.avatar ?? resolveMediaUrl(saved.avatar_url),
  }
}

function authUserToStoreUser(authUser: AuthUser, clinicId: string | null): User | null {
  const role = mapRole(authUser.role)
  // Unknown role → return null; callers force-logout instead of silently
  // granting receptionist access.
  if (!role) return null

  const name = authUser.username?.trim()
    || authUser.email.split('@')[0].replace(/[._]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())

  return {
    id: authUser.id,
    name,
    email: authUser.email,
    role,
    clinicId,
    specialty: authUser.specialty ?? undefined,
    phone: authUser.phone ?? undefined,
    bio: authUser.bio ?? undefined,
    avatar: resolveMediaUrl(authUser.avatar_url),
  }
}

function isTokenAlive(token: string): boolean {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]))
    return typeof payload.exp === 'number' && Date.now() < payload.exp * 1000 - 60_000
  } catch {
    return false
  }
}

async function ensureValidAccessToken(): Promise<string | null> {
  const accessToken = getAccessToken()
  if (accessToken && isTokenAlive(accessToken)) return accessToken

  const refreshToken = getRefreshToken()
  if (!refreshToken) return null

  try {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    })

    if (!res.ok) return null

    const json = await res.json()
    const { accessToken: newAccess, refreshToken: newRefresh } = json.data
    saveTokens(newAccess, newRefresh)
    return newAccess as string
  } catch {
    return null
  }
}

export const useAuthStore = create<AuthState>((set) => ({
  // Optimistically hydrate from localStorage — rehydrate() will correct this
  user: buildUser(getSavedUser()),
  isAuthenticated: !!getAccessToken(),
  isLoading: false,

  setUser: (user) => {
    saveUser({
      id: user.id,
      email: user.email,
      role: user.role.toUpperCase(),
      username: user.name,
      phone: user.phone ?? null,
      specialty: user.specialty ?? null,
      bio: user.bio ?? null,
      avatar: user.avatar,
      clinicId: user.clinicId ?? null,
    })
    set({ user, isAuthenticated: true })
  },

  syncFromAuthUser: (authUser) => {
    const clinicId = decodeClinicId(getAccessToken())
    const user = authUserToStoreUser(authUser, clinicId)

    if (!user) {
      // Unknown role — refuse to build a session (force logout).
      clearTokens()
      clearUser()
      set({ user: null, isAuthenticated: false })
      throw new Error(`Unknown role '${authUser.role}' — access denied.`)
    }

    persistAuthUser(authUser)
    set({ user, isAuthenticated: true })
  },

  logout: async () => {
    await apiLogout()
    set({ user: null, isAuthenticated: false })
  },

  forceLogout: () => {
    clearTokens()
    clearUser()
    set({ user: null, isAuthenticated: false })
  },

  setLoading: (isLoading) => set({ isLoading }),

  rehydrate: async () => {
    const token = await ensureValidAccessToken()

    if (!token) {
      clearTokens()
      clearUser()
      set({ user: null, isAuthenticated: false })
      return
    }

    const clinicId = decodeClinicId(token)

    try {
      const authUser = await fetchMe()
      const user = authUserToStoreUser(authUser, clinicId)
      if (!user) {
        // Unknown role on rehydrate — treat as unauthenticated.
        clearTokens()
        clearUser()
        set({ user: null, isAuthenticated: false })
        return
      }
      persistAuthUser(authUser)
      set({ user, isAuthenticated: true })
    } catch {
      const user = buildUser(getSavedUser())
      set({ user, isAuthenticated: !!user })
    }
  },
}))
