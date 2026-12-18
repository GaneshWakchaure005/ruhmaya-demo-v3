import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { Router, json } from 'express';
import { z } from 'zod';
import { hashStaffPassword } from '../src/ruhmaya/staff.ts';

const derive = promisify(scrypt);
const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(512)
});
const lifetime = 8 * 60 * 60 * 1000;
const cookie = { httpOnly: true, sameSite: 'strict', path: '/api' };
const digest = token => createHash('sha256').update(token).digest('hex');
function sessionKey(req) {
  return digest(req.headers.cookie?.match(/(?:^|;\s*)rm_client=([a-f0-9]{64})/)?.[1] ?? '');
}

export function clientAccounts() {
  const db = new DatabaseSync(new URL('../.env.client-accounts.sqlite', import.meta.url));
  db.exec(`
    CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (key TEXT PRIMARY KEY, client TEXT NOT NULL, expires INTEGER NOT NULL);
  `);
  const router = Router();
  router.use(json({ limit: '4kb' }));
  const attempts = new Map();
  router.post(['/register', '/login'], async (req, res) => {
    const now = Date.now();
    for (const [ip, entry] of attempts) if (entry.until <= now) attempts.delete(ip);
    const attempt = attempts.get(req.ip) ?? { count: 0, until: now + 900000 };
    attempts.set(req.ip, attempt);
    if (++attempt.count > 12) return res.sendStatus(429);
    const input = credentials.safeParse(req.body);
    if (!input.success) return res.sendStatus(400);
    const { email, password } = input.data;
    let id;
    if (req.path === '/register') {
      if (password.length < 12) return res.sendStatus(400);
      id = randomUUID();
      const hash = await hashStaffPassword(password);
      const result = db.prepare('INSERT INTO clients VALUES (?, ?, ?) ON CONFLICT(email) DO NOTHING').run(id, email, hash);
      if (!result.changes) return res.sendStatus(409);
    } else {
      const account = db.prepare('SELECT id, password FROM clients WHERE email = ?').get(email);
      const [, salt, expected] = account?.password.split(':') ?? ['', randomBytes(16).toString('hex'), ''];
      const actual = await derive(password, Buffer.from(salt, 'hex'), 32);
      if (!account || !timingSafeEqual(actual, Buffer.from(expected, 'hex'))) return res.sendStatus(401);
      id = account.id;
    }
    attempts.delete(req.ip);
    const token = randomBytes(32).toString('hex');
    db.prepare('DELETE FROM sessions WHERE expires <= ? OR key = ?').run(now, sessionKey(req));
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(digest(token), id, now + lifetime);
    res.cookie('rm_client', token, { ...cookie, maxAge: lifetime }).sendStatus(204);
  });
  router.post('/logout', (req, res) => {
    db.prepare('DELETE FROM sessions WHERE key = ?').run(sessionKey(req));
    res.clearCookie('rm_client', cookie).sendStatus(204);
  });
  return {
    async clientEmail(client) {
      return db.prepare('SELECT email FROM clients WHERE id = ?').get(client.id)?.email;
    },
    clients: {
      browser: { signInPath: '/client/sign-in', signInBeforeIntake: true },
      actions: ['booking:read', 'booking:change', 'history:read'],
      async authenticate(req) {
        const session = db.prepare('SELECT client FROM sessions WHERE key = ? AND expires > ?').get(sessionKey(req), Date.now());
        if (session) return { kind: 'client', id: session.client };
      }
    },
    features: () => [{ public: { path: '/accounts', router }, async close() { db.close(); } }]
  };
}
