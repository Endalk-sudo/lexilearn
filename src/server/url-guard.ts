/**
 * Outbound URL guard for the local AI provider.
 *
 * The Ollama base URL is user-configurable and reaches the server from the
 * settings UI. Without validation it is an SSRF primitive: a page allowed by
 * the CSRF guard could persist an arbitrary host and make every later mentor
 * prompt (including the learner's answers) go there. We therefore accept only
 * a bare http(s) origin on loopback by default. LAN/private addresses are an
 * explicit opt-in for people who run Ollama on another machine.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

function isIpv4Private(host: string): boolean {
  const parts = host.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  const [a, b] = parts
  return (
    a === 10 ||
    a === 172 && b >= 16 && b <= 31 ||
    a === 192 && b === 168 ||
    a === 169 && b === 254 // link-local (cloud metadata range)
  )
}

function isPrivateHost(host: string): boolean {
  if (isIpv4Private(host)) return true
  const lower = host.toLowerCase()
  return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')
}

/**
 * Validate and normalise a base URL to its bare origin.
 * Dropping path/query/fragment here also closes the `#` trick where an
 * appended `/api/tags` becomes a fragment and never reaches the intended path.
 */
export function safeLocalBaseUrl(raw: string | undefined | null, allowPrivate = false): string {
  if (!raw || !raw.trim()) throw new Error('A base URL is required')
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Error('Invalid base URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http(s) URLs are allowed')
  if (url.username || url.password) throw new Error('Credentials in the base URL are not allowed')

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!LOOPBACK_HOSTS.has(host) && host !== 'localhost') {
    if (!allowPrivate || !isPrivateHost(host)) {
      throw new Error('Only a local (loopback) Ollama URL is allowed. Set LEXILEARN_ALLOW_LAN_AI=1 to allow a private-network address.')
    }
  }
  return url.origin
}

export function isLanAiAllowed(): boolean {
  return process.env.LEXILEARN_ALLOW_LAN_AI === '1'
}
