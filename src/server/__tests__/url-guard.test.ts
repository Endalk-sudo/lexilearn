import { describe, it, expect } from 'vitest'
import { safeLocalBaseUrl } from '@/server/url-guard'

describe('safeLocalBaseUrl', () => {
  it('accepts loopback http origins and strips paths', () => {
    expect(safeLocalBaseUrl('http://127.0.0.1:11434/')).toBe('http://127.0.0.1:11434')
    expect(safeLocalBaseUrl('http://localhost:11434/some/path?x=1#y')).toBe('http://localhost:11434')
    expect(safeLocalBaseUrl('http://[::1]:11434')).toBe('http://[::1]:11434')
  })

  it('rejects non-http protocols', () => {
    expect(() => safeLocalBaseUrl('file:///etc/passwd')).toThrow()
    expect(() => safeLocalBaseUrl('ftp://127.0.0.1')).toThrow()
  })

  it('rejects credentials in the URL', () => {
    expect(() => safeLocalBaseUrl('http://user:pass@127.0.0.1:11434')).toThrow()
  })

  it('rejects public and metadata hosts by default', () => {
    expect(() => safeLocalBaseUrl('http://example.com')).toThrow()
    expect(() => safeLocalBaseUrl('http://169.254.169.254/latest/meta-data')).toThrow()
  })

  it('allows private LAN hosts only when explicitly enabled', () => {
    expect(() => safeLocalBaseUrl('http://192.168.1.10:11434')).toThrow()
    expect(safeLocalBaseUrl('http://192.168.1.10:11434', true)).toBe('http://192.168.1.10:11434')
  })

  it('rejects malformed URLs', () => {
    expect(() => safeLocalBaseUrl('not a url')).toThrow()
    expect(() => safeLocalBaseUrl('')).toThrow()
  })
})
