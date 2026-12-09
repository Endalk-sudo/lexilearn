import { NextResponse } from 'next/server'

// Minimal service marker. The real API lives at /api/lexilearn; health at /health.
export function GET() {
  return NextResponse.json({ ok: true, service: 'lexilearn', api: '/api/lexilearn' })
}
