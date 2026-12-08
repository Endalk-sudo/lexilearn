// Cross-site request forgery guard for the mutation endpoints.
//
// LexiLearn has no accounts and no cookies, so there is no ambient credential
// for an attacker to ride — but there IS an ambient one that matters here: the
// browser will happily send a POST from any page on the internet to
// http://localhost:8000/api/lexilearn. `action=reset` in particular would wipe
// the user's study history, and a `text/plain` body is a CORS "simple request"
// that triggers no preflight, so the browser sends it and the server runs it.
//
// Two headers close ordinary cross-site requests:
//   - Sec-Fetch-Site: browsers set this on every fetch/XHR. `cross-site` means
//     the request came from a different site, full stop.
//   - Origin vs Host: a same-origin request has Origin whose host equals the
//     Host it was sent to.
//
// Origin == Host alone is NOT sufficient: with DNS rebinding the attacker can
// make both read `attacker.tld:8000` while the request still lands on the local
// server. So the Host must also be on an allowlist of local addresses (or an
// address the owner explicitly opted into via LEXILEARN_ALLOWED_HOSTS).
//
// Non-browser clients (curl, the e2e runner, seed scripts) send neither header
// and are allowed through — the endpoint is local-only by design.

import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

function allowedHosts(): Set<string> {
  const extra = (process.env.LEXILEARN_ALLOWED_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  return new Set([...LOCAL_HOSTS, ...extra])
}

function hostName(host: string): string {
  try {
    return new URL(`http://${host}`).hostname.toLowerCase()
  } catch {
    return ''
  }
}

export function assertSameOrigin(req: NextRequest): NextResponse | null {
  if (req.headers.get('sec-fetch-site') === 'cross-site') {
    return NextResponse.json({ error: 'cross-site request blocked' }, { status: 403 })
  }

  const host = req.headers.get('host') || ''
  const hostname = hostName(host)
  // Requests without a Host (HTTP/1.0 style tooling) are allowed; a browser
  // always sends one, so this does not weaken the browser-facing guard.
  if (hostname && !allowedHosts().has(hostname) && !allowedHosts().has(host.toLowerCase())) {
    return NextResponse.json({ error: 'host not allowed' }, { status: 403 })
  }

  const origin = req.headers.get('origin')
  if (origin && host) {
    let originHost = ''
    try {
      originHost = new URL(origin).host
    } catch {
      originHost = ''
    }
    if (originHost !== host) {
      return NextResponse.json({ error: 'cross-site request blocked' }, { status: 403 })
    }
  }

  return null
}
