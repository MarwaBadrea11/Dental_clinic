/**
 * TX-05 tests — AppRouter route guards.
 * Guards are tested in isolation with MemoryRouter + lightweight placeholder
 * routes (no heavy pages are loaded).
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import {
  ProtectedRoute,
  PublicOnlyRoute,
  SuperOnlyRoute,
} from '../AppRouter'
import { useAuthStore } from '@/store/authStore'
import type { User } from '@/types'

function setAuth(user: User | null) {
  useAuthStore.setState({ user, isAuthenticated: !!user })
}

const clinicAdmin: User = {
  id: 'u1', name: 'Clinic Admin', email: 'a@b.c',
  role: 'admin', clinicId: 'c1',
}

const superAdmin: User = {
  id: 'u2', name: 'Super Ops', email: 's@b.c',
  role: 'adminSuper', clinicId: null,
}

/** Renders one guard at /target with placeholder destinations. */
function renderGuard(
  Guard: React.ComponentType<{ children: React.ReactNode }>,
  authUser: User | null,
) {
  setAuth(authUser)
  return render(
    <MemoryRouter initialEntries={['/target']}>
      <Routes>
        <Route path="/login"        element={<div data-testid="login" />} />
        <Route path="/"             element={<div data-testid="dashboard" />} />
        <Route path="/admin-super"  element={<div data-testid="admin-super" />} />
        <Route
          path="/target"
          element={<Guard><div data-testid="target" /></Guard>}
        />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  useAuthStore.setState({ user: null, isAuthenticated: false })
})

describe('TX-05 route guards', () => {
  // ── ProtectedRoute (clinic routes) ─────────────────────────────────────────
  it('unauthenticated user is redirected to login', () => {
    renderGuard(ProtectedRoute, null)
    expect(screen.getByTestId('login')).toBeInTheDocument()
    expect(screen.queryByTestId('target')).not.toBeInTheDocument()
  })

  it('clinic role reaches the protected content', () => {
    renderGuard(ProtectedRoute, clinicAdmin)
    expect(screen.getByTestId('target')).toBeInTheDocument()
  })

  it('adminSuper is redirected away from clinic routes to /admin-super', () => {
    renderGuard(ProtectedRoute, superAdmin)
    expect(screen.getByTestId('admin-super')).toBeInTheDocument()
    expect(screen.queryByTestId('target')).not.toBeInTheDocument()
  })

  // ── SuperOnlyRoute (platform panel) ───────────────────────────────────────
  it('clinic role visiting /admin-super is redirected to the dashboard', () => {
    renderGuard(SuperOnlyRoute, clinicAdmin)
    expect(screen.getByTestId('dashboard')).toBeInTheDocument()
    expect(screen.queryByTestId('admin-super')).not.toBeInTheDocument()
  })

  it('adminSuper reaches the admin-super panel content', () => {
    renderGuard(SuperOnlyRoute, superAdmin)
    expect(screen.getByTestId('target')).toBeInTheDocument()
  })

  it('unauthenticated user is redirected to login from the admin-super route', () => {
    renderGuard(SuperOnlyRoute, null)
    expect(screen.getByTestId('login')).toBeInTheDocument()
  })

  // ── PublicOnlyRoute (login screen) ────────────────────────────────────────
  it('authenticated clinic role on a public page is redirected to the dashboard', () => {
    renderGuard(PublicOnlyRoute, clinicAdmin)
    expect(screen.getByTestId('dashboard')).toBeInTheDocument()
  })

  it('authenticated adminSuper on a public page is redirected to /admin-super', () => {
    renderGuard(PublicOnlyRoute, superAdmin)
    expect(screen.getByTestId('admin-super')).toBeInTheDocument()
  })

  it('unauthenticated user stays on the public page', () => {
    renderGuard(PublicOnlyRoute, null)
    expect(screen.getByTestId('target')).toBeInTheDocument()
  })
})
