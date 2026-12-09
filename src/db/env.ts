import fs from 'node:fs'
import path from 'node:path'

/**
 * Resolve the SQLite database path without extra dependencies.
 * Priority: LEXILEARN_DB_URL (explicit override, e.g. for tests) > project-root
 * .env DATABASE_URL > ambient process.env > default.
 * Relative paths are always resolved against the project root (cwd), which
 * matches Next.js's dev server and all scripts.
 */
export function resolveDbPath(): string {
  const root = process.cwd()
  let url: string | undefined = process.env.LEXILEARN_DB_URL
  // Ambient env should beat the project file: `.env` is a default, not an
  // override (a deployment/CI runner sets DATABASE_URL expecting it to win).
  if (!url) url = process.env.DATABASE_URL
  if (!url) {
    try {
      const raw = fs.readFileSync(path.join(root, '.env'), 'utf8')
      const line = raw.split('\n').find((l) => l.startsWith('DATABASE_URL='))
      if (line) url = line.slice('DATABASE_URL='.length).trim().replace(/^["']|["']$/g, '')
    } catch {
      // .env missing — fall through
    }
  }
  if (!url) url = 'file:./db/custom.db'
  let p = url.replace(/^file:/, '')
  if (!path.isAbsolute(p)) p = path.resolve(root, p)

  // Refuse a database that lives inside the build output. The tracer copies the
  // project into .next/standalone, so `.next/standalone/db/custom.db` is a
  // build-time *snapshot*. A server started from that directory resolves
  // relative to its own cwd and would silently read and write the snapshot,
  // diverging from the real study database with no visible error. Failing loudly
  // is far better than quietly teaching on last month's progress.
  //
  // Only .next/ is rejected: an absolute path outside the project root is a
  // legitimate override (LEXILEARN_DB_URL is how scripts/e2e-isolated.sh points
  // the server at a throwaway clone in $TMPDIR).
  // Detect `.next` anywhere in the absolute path: when the server is started
  // from `.next/standalone`, `root` is already inside the build output, so a
  // relative check would miss the bundled snapshot entirely.
  if (p.split(path.sep).includes('.next')) {
    throw new Error(
      `Refusing to use a database inside the build output (got "${p}"). ` +
      'Run the server from the project root, or set LEXILEARN_DB_URL to a path ' +
      'outside .next/. A .next/** path almost certainly means you started the ' +
      'standalone server from .next/standalone, where a stale copy of your ' +
      'database was bundled.'
    )
  }

  // A fresh clone has no db/ directory (it is gitignored); better-sqlite3
  // cannot create the parent, so both the app and drizzle-kit fail on first run.
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true })
  } catch {
    // Best effort: an unwritable path will surface a clearer error on open.
  }

  return p
}
