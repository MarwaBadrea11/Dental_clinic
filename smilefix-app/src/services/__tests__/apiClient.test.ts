/**
 * TX-05 tests — apiClient 402 handling, 401 session-expired, public paths.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { apiClient, ApiError } from '../apiClient'
import { saveTokens, getAccessToken } from '../authService'

const ACCESS_KEY = 'smilefix_access_token'
const REFRESH_KEY = 'smilefix_refresh_token'

function b64url(obj: unknown): string {
  return btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function makeAliveToken(): string {
  return `${b64url({})}.${b64url({ exp: Math.floor(Date.now() / 1000) + 3600, clinic_id: 'c1' })}.sig`
}

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

describe('TX-05 apiClient: 402 subscription-blocked', () => {
  beforeEach(() => {
    localStorage.clear()
    saveTokens(makeAliveToken(), 'refresh-token-value')
    globalThis.fetch = vi.fn()
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('dispatches subscription:blocked with the backend message and throws ApiError(402)', async () => {
    const blocked = vi.fn()
    window.addEventListener('subscription:blocked', blocked)

    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonResponse(402, {
        success: false,
        data: null,
        error: 'Your clinic subscription is suspended. Contact your administrator.',
        meta: null,
      }),
    )

    await expect(apiClient.get('/patients')).rejects.toMatchObject({
      status: 402,
      message: expect.stringContaining('suspended'),
    })

    // Event dispatched exactly once with the message
    expect(blocked).toHaveBeenCalledTimes(1)
    const detail = (blocked.mock.calls[0][0] as CustomEvent).detail
    expect(detail.message).toContain('suspended')

    // Tokens NOT cleared — the user stays logged in
    expect(getAccessToken()).toBe(makeAliveToken())
    expect(localStorage.getItem(ACCESS_KEY)).not.toBeNull()
    expect(localStorage.getItem(REFRESH_KEY)).toBe('refresh-token-value')
  })

  it('402 is NOT treated like 401 (no session-expired event)', async () => {
    const sessionExpired = vi.fn()
    window.addEventListener('auth:session-expired', sessionExpired)

    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonResponse(402, { error: 'Your trial period has expired.' }),
    )

    await expect(apiClient.get('/patients')).rejects.toBeInstanceOf(ApiError)
    expect(sessionExpired).not.toHaveBeenCalled()
    expect(localStorage.getItem(ACCESS_KEY)).not.toBeNull()
  })
})

describe('TX-05 apiClient: 401 still follows session-expired path', () => {
  beforeEach(() => {
    localStorage.clear()
    saveTokens(makeAliveToken(), 'refresh-token-value')
    globalThis.fetch = vi.fn()
  })

  it('clears tokens and dispatches auth:session-expired when refresh also fails', async () => {
    const sessionExpired = vi.fn()
    window.addEventListener('auth:session-expired', sessionExpired)

    // Every fetch (original request AND the refresh attempt) returns 401
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonResponse(401, { error: 'Unauthorized' }),
    )

    await expect(apiClient.get('/patients')).rejects.toMatchObject({ status: 401 })

    expect(sessionExpired).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(ACCESS_KEY)).toBeNull()
    expect(localStorage.getItem(REFRESH_KEY)).toBeNull()
  })
})

describe('TX-05 apiClient: public /auth/register-clinic path', () => {
  beforeEach(() => {
    localStorage.clear()
    globalThis.fetch = vi.fn()
  })

  it('never attaches a token and never triggers refresh or session-expired', async () => {
    const sessionExpired = vi.fn()
    window.addEventListener('auth:session-expired', sessionExpired)

    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonResponse(201, {
        success: true,
        data: { clinic: { id: 'c1', slug: 'x' }, admin: { id: 'u1' } },
      }),
    )

    // No tokens in storage at all — a public self-registration caller
    const result = await apiClient.post('/auth/register-clinic', {
      clinic_name: 'X', admin_name: 'Y', admin_email: 'a@b.c', admin_password: 'Str0ng!Pass1',
    })

    expect(result).toEqual({ clinic: { id: 'c1', slug: 'x' }, admin: { id: 'u1' } })

    // Exactly one fetch — no refresh round-trip
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)

    const [url, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(String(url)).toContain('/api/v1/auth/register-clinic')
    const headers = (init as RequestInit).headers as Record<string, string>
    expect(headers['Authorization']).toBeUndefined()

    expect(sessionExpired).not.toHaveBeenCalled()
  })
})
