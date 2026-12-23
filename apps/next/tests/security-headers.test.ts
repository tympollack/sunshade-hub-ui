import { describe, expect, it, afterEach } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

function loadHeadersConfig() {
  const resolved = require.resolve('../next.config.js')
  delete require.cache[resolved]
  return require('../next.config.js')
}

describe('next.config.js security headers', () => {
  const originalEnv = process.env.SECURITY_CSP_REPORT_ONLY

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.SECURITY_CSP_REPORT_ONLY
    } else {
      process.env.SECURITY_CSP_REPORT_ONLY = originalEnv
    }
  })

  it('emits hardened baseline headers, self camera/mic permissions for /live, and Report-Only CSP', async () => {
    delete process.env.SECURITY_CSP_REPORT_ONLY
    const config = loadHeadersConfig()
    const entries = await config.headers()
    const globalEntry = entries.find((e: { source: string }) => e.source === '/(.*)')
    expect(globalEntry).toBeDefined()

    const map = new Map<string, string>(
      globalEntry.headers.map((h: { key: string; value: string }) => [h.key, h.value])
    )
    expect(map.get('Strict-Transport-Security')).toBe('max-age=63072000; includeSubDomains; preload')
    expect(map.get('X-Content-Type-Options')).toBe('nosniff')
    expect(map.get('X-Frame-Options')).toBe('SAMEORIGIN')
    expect(map.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
    expect(map.get('Permissions-Policy')).toContain('camera=(self)')
    expect(map.get('Permissions-Policy')).toContain('microphone=(self)')
    expect(map.has('Content-Security-Policy-Report-Only')).toBe(true)
    expect(map.has('Content-Security-Policy')).toBe(false)
    expect(map.get('Content-Security-Policy-Report-Only')).toContain('https://*.sunshade.icu')
    expect(map.get('Content-Security-Policy-Report-Only')).toContain('https://*.r2.dev')
  })

  it('stays Report-Only even if SECURITY_CSP_REPORT_ONLY=false until nonce middleware is enabled', async () => {
    process.env.SECURITY_CSP_REPORT_ONLY = 'false'
    const config = loadHeadersConfig()
    const entries = await config.headers()
    const globalEntry = entries.find((e: { source: string }) => e.source === '/(.*)')
    const map = new Map<string, string>(
      globalEntry.headers.map((h: { key: string; value: string }) => [h.key, h.value])
    )
    expect(map.has('Content-Security-Policy-Report-Only')).toBe(true)
    expect(map.has('Content-Security-Policy')).toBe(false)
  })

  it('preserves no-referrer override on /reset-password routes', async () => {
    const config = loadHeadersConfig()
    const entries = await config.headers()
    for (const source of ['/reset-password', '/reset-password/:path*']) {
      const entry = entries.find((e: { source: string }) => e.source === source)
      expect(entry).toBeDefined()
      expect(entry.headers).toContainEqual({ key: 'Referrer-Policy', value: 'no-referrer' })
    }
  })
})
