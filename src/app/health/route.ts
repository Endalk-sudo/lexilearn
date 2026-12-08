import { NextResponse } from 'next/server'

// Lightweight liveness probe for local process managers / e2e wait loops.
// Deliberately touches no database: it answers "is the server up", not
// "is the data healthy" (that is `pnpm db:verify`).
export const dynamic = 'force-dynamic'

export function GET() {
  return NextResponse.json({ ok: true, uptime: Math.round(process.uptime()) })
}
