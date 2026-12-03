/**
 * TX-04b: Bootstrap / reset an ADMIN_SUPER user.
 *
 * Creates a new ADMIN_SUPER user (clinic_id NULL) or, if the email already
 * exists as ADMIN_SUPER, resets its password.
 *
 * Usage:
 *   node scripts/create-admin-super.mjs --email a@b.com --password 'xxxx' [--username Name]
 *   ADMIN_SUPER_EMAIL=a@b.com ADMIN_SUPER_PASSWORD='xxxx' node scripts/create-admin-super.mjs
 *
 * Rules:
 *   - Password MUST be at least 12 characters (script refuses otherwise).
 *   - No credentials are hardcoded or logged.
 *   - If the email exists with a NON-ADMIN_SUPER role, the script aborts
 *     (it will not silently change an existing clinic user's role).
 */

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import bcrypt from 'bcrypt';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..');

// ── Load .env (same parser as migrate.mjs) ───────────────────────────────────
function loadEnv(p) {
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    process.env[k] = process.env[k] ?? v;
  }
}
loadEnv(resolve(projectRoot, '.env'));

// ── Parse args (CLI flags override env vars) ─────────────────────────────────
function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : undefined;
}

const email    = arg('email')    ?? process.env.ADMIN_SUPER_EMAIL;
const password = arg('password') ?? process.env.ADMIN_SUPER_PASSWORD;
const username = arg('username') ?? email?.split('@')[0];

// ── Validation ────────────────────────────────────────────────────────────────
if (!email || !password || !username) {
  console.error(
    'Missing required values. Provide --email, --password, and optionally --username\n' +
    '(or set ADMIN_SUPER_EMAIL / ADMIN_SUPER_PASSWORD / ADMIN_SUPER_USERNAME).',
  );
  process.exit(1);
}

if (password.length < 12) {
  console.error(
    `Refusing to create ADMIN_SUPER: password must be at least 12 characters (got ${password.length}).`,
  );
  process.exit(1);
}

// ── Connect to DB (same config source as migrate.mjs) ──────────────────────────
const Knex = (await import('knex')).default;
const { default: knexConfig } = await import('../src/db/knexfile.js');
const env = process.env.NODE_ENV || 'development';
const db = Knex(knexConfig[env] ?? knexConfig['development']);

try {
  const existing = await db('users').whereRaw('LOWER(email) = LOWER(?)', [email]).first();

  if (existing && existing.role !== 'ADMIN_SUPER') {
    console.error(
      `ABORT: a user with this email already exists with role '${existing.role}'. ` +
      'This script only creates/resets ADMIN_SUPER accounts — it will not change an existing clinic user.',
    );
    process.exit(1);
  }

  const hash = await bcrypt.hash(password, 12);

  if (existing) {
    await db('users')
      .where({ id: existing.id })
      .update({ password_hash: hash, is_active: true });
    console.log(`✓ ADMIN_SUPER password reset for ${email}`);
  } else {
    await db('users').insert({
      username,
      email,
      password_hash: hash,
      role: 'ADMIN_SUPER',
      clinic_id: null,
      is_active: true,
    });
    console.log(`✓ ADMIN_SUPER created: ${email}`);
  }
} finally {
  await db.destroy();
}
