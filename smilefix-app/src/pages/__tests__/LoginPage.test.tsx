/**
 * TX-05 tests — LoginPage: no demo credentials, role-based post-login routing.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HashRouter } from 'react-router-dom'
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'

// Minimal i18n so useTranslation works in tests
if (!i18next.isInitialized) {
  void i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: {} } },
  })
}

// Mock only `login` in authService; everything else stays real
vi.mock('@/services/authService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/authService')>()
  return {
    ...actual,
    login: vi.fn(async () => {
      const b64 = (o: unknown) =>
        btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      const token = `${b64({})}.${b64({ exp: Math.floor(Date.now() / 1000) + 3600, clinic_id: null })}.sig`
      // login() persists tokens before returning — replicate that contract
      localStorage.setItem('smilefix_access_token', token)
      localStorage.setItem('smilefix_refresh_token', 'refresh-token-value')
      return {
        accessToken: token,
        refreshToken: 'refresh-token-value',
        user: { id: 'u9', email: 'super@test.local', role: 'ADMIN_SUPER', username: 'Super Ops' },
      }
    }),
  }
})

import LoginPageDefault from '../LoginPage'
import { useAuthStore } from '@/store/authStore'

beforeEach(() => {
  localStorage.clear()
  useAuthStore.setState({ user: null, isAuthenticated: false })
  window.location.hash = ''
})

describe('TX-05 LoginPage: demo credentials removed', () => {
  it('email and password inputs are empty on first render', () => {
    const { container } = render(
      <HashRouter>
        <LoginPageDefault />
      </HashRouter>,
    )

    const email    = container.querySelector('#login-email') as HTMLInputElement
    const password = container.querySelector('#login-password') as HTMLInputElement

    expect(email).not.toBeNull()
    expect(password).not.toBeNull()
    expect(email.value).toBe('')
    expect(password.value).toBe('')
  })

  it('no hardcoded demo credentials appear in the rendered output', () => {
    const { container } = render(
      <HashRouter>
        <LoginPageDefault />
      </HashRouter>,
    )
    expect(container.innerHTML).not.toContain('admin@smilefix.com')
    expect(container.innerHTML).not.toContain('Admin@1234')
    expect(container.innerHTML).not.toContain('dr.smith@smilefix.com')
  })
})

describe('TX-05 LoginPage: post-login routing by role', () => {
  it('ADMIN_SUPER login navigates to /admin-super (not the clinic dashboard)', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <HashRouter>
        <LoginPageDefault />
      </HashRouter>,
    )

    const email    = container.querySelector('#login-email') as HTMLInputElement
    const password = container.querySelector('#login-password') as HTMLInputElement
    await user.type(email, 'super@test.local')
    await user.type(password, 'SomePass@1234')

    const submit = container.querySelector('button[type="submit"]') as HTMLButtonElement
    expect(submit).not.toBeNull()
    await user.click(submit)

    await waitFor(() => {
      expect(useAuthStore.getState().user?.role).toBe('adminSuper')
    })
    await waitFor(() => {
      expect(window.location.hash).toBe('#/admin-super')
    })
  })
})
