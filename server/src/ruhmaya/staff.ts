import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { digest } from '../brainer/security.js';
import type { Staff } from './access.js';
import { id, Problem, unauthenticated } from './http.js';
import { ttl } from './records.js';
import type { RecordBase, Records } from './records.js';

const derive = promisify(scrypt);
const sessionToken = /^[a-f0-9]{64}$/;
const passwordHash = /^scrypt:[a-f0-9]{32}:[a-f0-9]{64}$/;
const lifetime = 8 * 60 * 60 * 1000;
const attemptWindow = 15 * 60 * 1000;
const username = z.string().trim().toLowerCase().min(1).max(254);
export const signInInput = z.strictObject({ username, password: z.string().min(1).max(512) });
const accountSchema = z.strictObject({ id, username, role: z.enum(['owner', 'instructor']), passwordHash: z.string().regex(passwordHash) });
type Account = z.infer<typeof accountSchema>;

interface Session extends RecordBase {
  accountId: string;
  credentialVersion: string;
}

export function loadStaffAccounts(value?: string): Account[] {
  if (!value) return [];
  try {
    const accounts = z.array(accountSchema).max(1000).parse(JSON.parse(value));
    if (new Set(accounts.map(account => account.username)).size !== accounts.length ||
        new Set(accounts.map(account => account.id)).size !== accounts.length) throw new Error();
    return accounts;
  } catch {
    throw new Error('Invalid RUHMAYA_STAFF_ACCOUNTS');
  }
}

export async function hashStaffPassword(password: string) {
  if (!password || password.length > 512) throw new Error('Password must contain 1 to 512 characters');
  const salt = randomBytes(16);
  return 'scrypt:' + salt.toString('hex') + ':' + (await derive(password, salt, 32) as Buffer).toString('hex');
}

export class StaffSessions {
  private readonly sessions;
  private readonly attempts = new Map<string, { count: number; until: number }>();
  private readonly accountsByName;
  private readonly accountsById;
  private readonly cookieName;
  private readonly dummyHash = 'scrypt:' + randomBytes(16).toString('hex') + ':' + randomBytes(32).toString('hex');
  private active = 0;

  constructor(records: Records, accounts: Account[], private readonly secure: boolean) {
    this.sessions = records.table<Session>('staff_sessions', [ttl]);
    this.accountsByName = new Map(accounts.map(account => [account.username, account]));
    this.accountsById = new Map(accounts.map(account => [account.id, account]));
    this.cookieName = secure ? '__Host-ruhmaya_staff' : 'ruhmaya_staff';
  }

  isInstructor(id: string) {
    return this.accountsById.get(id)?.role === 'instructor';
  }

  instructors() {
    return [...this.accountsById.values()].filter(account => account.role === 'instructor')
      .map(account => ({ id: account.id }));
  }

  async signIn(req: Request, res: Response) {
    const input = signInInput.parse(req.body);
    const now = Date.now();
    const key = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const previous = this.attempts.get(key);
    if (this.attempts.size >= 10_000) {
      for (const [ip, attempt] of this.attempts) if (attempt.until <= now) this.attempts.delete(ip);
    }
    const attempt = previous && previous.until > now ? previous : { count: 0, until: now + attemptWindow };
    if (attempt.count >= 10 || this.active >= 4 || (!this.attempts.has(key) && this.attempts.size >= 10_000)) {
      throw new Problem(429, 'RATE_LIMIT', 'Try signing in again later.');
    }
    attempt.count++;
    this.attempts.set(key, attempt);
    this.active++;
    const account = this.accountsByName.get(input.username);
    try {
      const [, salt, expected] = (account?.passwordHash ?? this.dummyHash).split(':');
      const actual = await derive(input.password, Buffer.from(salt, 'hex'), 32) as Buffer;
      if (!timingSafeEqual(actual, Buffer.from(expected, 'hex')) || !account) throw unauthenticated();
    } finally {
      this.active--;
    }
    this.attempts.delete(key);
    const oldToken = this.token(req);
    if (oldToken) await this.sessions.remove(digest(oldToken));
    const token = randomBytes(32).toString('hex');
    await this.sessions.insert({
      _id: digest(token), accountId: account.id, credentialVersion: digest(account.passwordHash),
      createdAt: now, expiresAt: new Date(now + lifetime)
    });
    res.cookie(this.cookieName, token, { ...this.cookieOptions(), maxAge: lifetime });
    return this.toStaff(account);
  }

  async authenticate(req: Request): Promise<Staff | undefined> {
    const token = this.token(req);
    const session = token && await this.sessions.get(digest(token));
    if (!session) return;
    const account = this.accountsById.get(session.accountId);
    if (account && digest(account.passwordHash) === session.credentialVersion) return this.toStaff(account);
  }

  async signOut(req: Request, res: Response) {
    const token = this.token(req);
    if (token) await this.sessions.remove(digest(token));
    res.clearCookie(this.cookieName, this.cookieOptions());
  }

  private token(req: Request) {
    const token = req.get('cookie')?.split(';').map(value => value.trim())
      .find(value => value.startsWith(this.cookieName + '='))?.slice(this.cookieName.length + 1);
    if (token && sessionToken.test(token)) return token;
  }

  private cookieOptions() {
    return { path: '/', httpOnly: true, sameSite: 'lax' as const, secure: this.secure };
  }

  private toStaff(account: Account): Staff {
    return { kind: 'staff', id: account.id, role: account.role };
  }
}
