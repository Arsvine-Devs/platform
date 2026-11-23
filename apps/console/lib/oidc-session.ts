import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readEnv } from '@arsvine/env';
import { cookies } from 'next/headers';
import type { NextRequest, NextResponse } from 'next/server';
import {
  OIDC_SESSION_COOKIE,
  OIDC_SESSION_TTL_SECONDS,
  refreshOidcTokens,
  type OidcTokens,
} from './oidc';
import type { AuthenticatedSession } from './auth';
import { getConsoleRedis } from './console-redis';

type StoredOidcSession = OidcTokens & AuthenticatedSession & { authSource: 'oidc' };

type SessionRuntime = {
  sessions: Map<string, { value: string; expiresAt: number }>;
  refreshes: Map<string, Promise<StoredOidcSession | null>>;
};

const runtime = globalThis as typeof globalThis & { arsvineConsoleSessions?: SessionRuntime };
const { sessions: localSessions, refreshes } = (runtime.arsvineConsoleSessions ??= {
  sessions: new Map(),
  refreshes: new Map(),
});

function key() {
  const secret = readEnv('SESSION_SECRET');
  if (!secret) throw new Error('Missing SESSION_SECRET');
  return createHash('sha256').update(secret).digest();
}

function encrypt(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ciphertext.toString('base64url')}`;
}

function decrypt(value: string) {
  const [iv, tag, ciphertext] = value.split('.');
  if (!iv || !tag || !ciphertext) throw new Error('Invalid OIDC session envelope');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

async function write(id: string, value: string) {
  const store = getConsoleRedis();
  if (store) {
    await store.set(`oidc:${id}`, value, 'EX', OIDC_SESSION_TTL_SECONDS);
    return;
  }
  localSessions.set(id, { value, expiresAt: Date.now() + OIDC_SESSION_TTL_SECONDS * 1000 });
}

async function read(id: string) {
  const store = getConsoleRedis();
  if (store) return store.get(`oidc:${id}`);
  const entry = localSessions.get(id);
  if (!entry || entry.expiresAt <= Date.now()) {
    localSessions.delete(id);
    return null;
  }
  return entry.value;
}

async function remove(id: string) {
  const store = getConsoleRedis();
  if (store) await store.del(`oidc:${id}`);
  localSessions.delete(id);
}

async function replaceActive(id: string, session: StoredOidcSession) {
  const value = encrypt(JSON.stringify(session));
  const store = getConsoleRedis();
  if (store) return (await store.set(`oidc:${id}`, value, 'KEEPTTL', 'XX')) === 'OK';
  const current = localSessions.get(id);
  if (!current || current.expiresAt <= Date.now()) return false;
  localSessions.set(id, { ...current, value });
  return true;
}

export async function createOidcSession(tokens: OidcTokens) {
  const id = randomBytes(32).toString('base64url');
  const session: StoredOidcSession = {
    ...tokens,
    userId: tokens.userId,
    email: tokens.email,
    role: tokens.role,
    csrf: randomBytes(18).toString('base64url'),
    exp: Date.now() + OIDC_SESSION_TTL_SECONDS * 1000,
    sessionVersion: 1,
    authAt: Date.now(),
    amr: 'oidc',
    authSource: 'oidc',
  };
  await write(id, encrypt(JSON.stringify(session)));
  return { id, session };
}

async function readSession(id: string | undefined): Promise<StoredOidcSession | null> {
  if (!id) return null;
  const value = await read(id);
  if (!value) return null;
  try {
    const session = JSON.parse(decrypt(value)) as StoredOidcSession;
    if (session.exp <= Date.now() || session.authSource !== 'oidc') {
      await remove(id);
      return null;
    }
    return session;
  } catch {
    await remove(id);
    return null;
  }
}

async function refreshSession(id: string): Promise<StoredOidcSession | null> {
  const session = await readSession(id);
  if (!session || session.expiresAt > Date.now() + 30_000) return session;
  const updated = await refreshOidcTokens(session);
  if (!updated) {
    await remove(id);
    return null;
  }
  const refreshed = { ...session, ...updated };
  if (refreshed.exp <= Date.now() || !(await replaceActive(id, refreshed))) return null;
  return refreshed;
}

async function getOidcSession(id: string | undefined): Promise<StoredOidcSession | null> {
  const session = await readSession(id);
  if (!id || !session || session.expiresAt > Date.now() + 30_000) return session;
  let pending = refreshes.get(id);
  if (!pending) {
    pending = refreshSession(id).finally(() => refreshes.delete(id));
    refreshes.set(id, pending);
  }
  return pending;
}

export async function deleteOidcSession(id: string | undefined) {
  if (!id) return null;
  await refreshes.get(id)?.catch(() => null);
  const session = await readSession(id);
  await remove(id);
  return session;
}

export function oidcSessionIdFromRequest(request: NextRequest) {
  return request.cookies.get(OIDC_SESSION_COOKIE)?.value;
}

export async function getOidcSessionFromRequest(request: NextRequest) {
  return getOidcSession(oidcSessionIdFromRequest(request));
}

export async function getOidcSessionFromCookieStore() {
  const store = await cookies();
  return getOidcSession(store.get(OIDC_SESSION_COOKIE)?.value);
}

export function applyOidcSessionCookies(response: NextResponse, id: string, csrf: string) {
  response.cookies.set(OIDC_SESSION_COOKIE, id, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: OIDC_SESSION_TTL_SECONDS,
  });
  response.cookies.set('arsvine_admin_csrf', csrf, {
    httpOnly: false,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: OIDC_SESSION_TTL_SECONDS,
  });
}

export function clearOidcSessionCookie(response: NextResponse) {
  response.cookies.set(OIDC_SESSION_COOKIE, '', {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
}
