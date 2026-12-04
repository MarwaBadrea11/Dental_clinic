/**
 * Vitest setup — runs before every test file.
 * Loads jest-dom matchers and provides a clean jsdom environment.
 */
import { beforeEach } from 'vitest'
import '@testing-library/jest-dom/vitest'

// jsdom lacks matchMedia (used by some UI components)
if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  })
}

// Clean up localStorage + the saved auth state between tests
beforeEach(() => {
  localStorage.clear()
})
