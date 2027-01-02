// The phone app's sign-in, against the real better-auth (jest cannot load its
// ESM server build, so this runs under `node --test`). It builds better-auth
// with the same plugins, trusted origins and cookie attributes as auth.ts, on
// an in-memory database, and checks:
//   - web sign-in from the site's own origin sets the same session cookie with
//     and without the Expo plugin, and an untrusted origin is still refused;
//   - the app's request (no Origin, `expo-origin: autoauthor://`) signs in,
//     including two-step sign-in, and its cookie carries the signature the
//     FastAPI backend checks (backend/app/core/better_auth_session.py);
//   - a redirect back to the app's scheme is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

process.env.BETTER_AUTH_URL = 'https://dev.example.test';
const SECRET = 'test-secret-for-the-mobile-sign-in-check-0123456789';
const BASE = process.env.BETTER_AUTH_URL;
const WEB = { origin: BASE };
const APP = { 'expo-origin': 'autoauthor://' };
const PASSWORD = 'Correct-Horse-9-battery';

const { betterAuth } = await import('better-auth');
const { memoryAdapter } = await import('better-auth/adapters/memory');
const { twoFactor } = await import('better-auth/plugins');
const { createAuthMiddleware } = await import('better-auth/api');
const { expo } = await import('@better-auth/expo');
const { getDefaultCookieAttributes } = await import('../src/lib/auth-cookies.ts');
const { MOBILE_TRUSTED_ORIGINS, rejectAppSchemeRedirect } = await import('../src/lib/auth-mobile.ts');

function makeAuth({ withExpo }) {
  return betterAuth({
    baseURL: BASE,
    secret: SECRET,
    database: memoryAdapter({ user: [], session: [], account: [], verification: [], twoFactor: [] }),
    plugins: withExpo ? [twoFactor(), expo()] : [twoFactor()],
    ...(withExpo ? { trustedOrigins: MOBILE_TRUSTED_ORIGINS } : {}),
    hooks: withExpo ? { before: createAuthMiddleware(rejectAppSchemeRedirect) } : {},
    emailAndPassword: { enabled: true },
    emailVerification: { sendVerificationEmail: async () => {} },
    rateLimit: { enabled: false },
    advanced: { defaultCookieAttributes: getDefaultCookieAttributes() },
  });
}

/** One request through better-auth's handler; `cookies` is sent as the Cookie header. */
async function call(auth, path, { headers = {}, body, cookies, method = body ? 'POST' : 'GET' } = {}) {
  const h = new Headers({ ...headers, ...(body ? { 'content-type': 'application/json' } : {}) });
  if (cookies) h.set('cookie', cookies);
  const res = await auth.handler(new Request(`${BASE}/api/auth${path}`, { method, headers: h, body: body && JSON.stringify(body) }));
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, setCookies: res.headers.getSetCookie(), location: res.headers.get('location') };
}

/** name=value pairs from Set-Cookie lines, as the Expo client stores and resends them. */
const jar = (setCookies) => setCookies.map((c) => c.split(';')[0]).filter((p) => !p.endsWith('=')).join('; ');
const attributes = (setCookie) => setCookie.split(';').slice(1).map((a) => a.trim().toLowerCase().replace(/^max-age=\d+$/, 'max-age')).sort();
// A cleared cookie (empty value, Max-Age=0) is not a session.
const sessionCookie = (setCookies) => setCookies.find((c) => c.startsWith('__Secure-better-auth.session_token=') && !c.startsWith('__Secure-better-auth.session_token=;'));

/** The FastAPI backend's check: url-decoded "<token>.<base64 HMAC-SHA256(secret, token)>". */
function fastApiAccepts(setCookie) {
  const value = decodeURIComponent(setCookie.split(';')[0].split('=').slice(1).join('='));
  const dot = value.lastIndexOf('.');
  const token = value.slice(0, dot);
  return dot > 0 && value.slice(dot + 1) === createHmac('sha256', SECRET).update(token).digest('base64');
}

async function signUp(auth, email) {
  const res = await call(auth, '/sign-up/email', { headers: WEB, body: { email, password: PASSWORD, name: 'Test Writer' } });
  assert.equal(res.status, 200, JSON.stringify(res.json));
}

// RFC 6238 TOTP, SHA-1, 6 digits, 30 s: better-auth's defaults.
function totp(base32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = mac[mac.length - 1] & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1e6).padStart(6, '0');
}

test('web sign-in sets the same session cookie with and without the Expo plugin', async () => {
  const results = [];
  for (const withExpo of [false, true]) {
    const auth = makeAuth({ withExpo });
    await signUp(auth, 'web@example.test');
    const res = await call(auth, '/sign-in/email', { headers: WEB, body: { email: 'web@example.test', password: PASSWORD } });
    assert.equal(res.status, 200);
    const cookie = sessionCookie(res.setCookies);
    assert.ok(cookie, 'a session cookie');
    assert.ok(fastApiAccepts(cookie));
    results.push({ names: res.setCookies.map((c) => c.split('=')[0]).sort(), attributes: attributes(cookie) });
  }
  assert.deepEqual(results[1], results[0]);
  assert.ok(results[0].attributes.includes('domain=.dev.example.test'));
  assert.ok(results[0].attributes.includes('httponly'));
  assert.ok(results[0].attributes.includes('samesite=lax'));
});

test('an untrusted origin is still refused, with or without an expo-origin header', async () => {
  const auth = makeAuth({ withExpo: true });
  await signUp(auth, 'csrf@example.test');
  const body = { email: 'csrf@example.test', password: PASSWORD };
  for (const headers of [
    { origin: 'https://evil.example' },
    { origin: 'https://evil.example', ...APP }, // a browser's Origin always wins over expo-origin
    { 'expo-origin': 'evilapp://' },
  ]) {
    const res = await call(auth, '/sign-in/email', { headers, body });
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.equal(sessionCookie(res.setCookies), undefined);
  }
});

test('the app signs in and its cookie is one the FastAPI backend accepts', async () => {
  const auth = makeAuth({ withExpo: true });
  await signUp(auth, 'app@example.test');
  const res = await call(auth, '/sign-in/email', { headers: APP, body: { email: 'app@example.test', password: PASSWORD } });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const cookie = sessionCookie(res.setCookies);
  assert.ok(cookie && fastApiAccepts(cookie));
  const session = await call(auth, '/get-session', { headers: APP, cookies: jar(res.setCookies) });
  assert.equal(session.json?.user?.email, 'app@example.test');
});

test('two-step sign-in works from the app', async () => {
  const auth = makeAuth({ withExpo: true });
  const email = 'totp@example.test';
  await signUp(auth, email);
  const first = await call(auth, '/sign-in/email', { headers: WEB, body: { email, password: PASSWORD } });
  const enable = await call(auth, '/two-factor/enable', { headers: WEB, cookies: jar(first.setCookies), body: { password: PASSWORD } });
  assert.equal(enable.status, 200, JSON.stringify(enable.json));
  const secret = new URL(enable.json.totpURI).searchParams.get('secret');
  const confirm = await call(auth, '/two-factor/verify-totp', { headers: WEB, cookies: jar(first.setCookies), body: { code: totp(secret) } });
  assert.equal(confirm.status, 200, JSON.stringify(confirm.json));

  const step1 = await call(auth, '/sign-in/email', { headers: APP, body: { email, password: PASSWORD } });
  assert.equal(step1.status, 200);
  assert.equal(step1.json.twoFactorRedirect, true);
  assert.equal(sessionCookie(step1.setCookies), undefined, 'no session before the second step');
  const step2 = await call(auth, '/two-factor/verify-totp', { headers: APP, cookies: jar(step1.setCookies), body: { code: totp(secret) } });
  assert.equal(step2.status, 200, JSON.stringify(step2.json));
  const cookie = sessionCookie(step2.setCookies);
  assert.ok(cookie && fastApiAccepts(cookie));
});

test('a redirect back to the app scheme is refused', async () => {
  const auth = makeAuth({ withExpo: true });
  await signUp(auth, 'redirect@example.test');
  for (const [path, body] of [
    ['/send-verification-email', { email: 'redirect@example.test', callbackURL: 'autoauthor://signed-in' }],
    ['/request-password-reset', { email: 'redirect@example.test', redirectTo: 'AutoAuthor://reset' }],
  ]) {
    const res = await call(auth, path, { headers: WEB, body });
    assert.equal(res.status, 400, path);
  }
  // The emailed links are GETs with the address in the query: refused before
  // the token is even looked at, so no redirect can carry a cookie to the app.
  for (const path of ['/verify-email?token=any&callbackURL=autoauthor%3A%2F%2Fsigned-in', '/reset-password/any?callbackURL=%20autoauthor://reset']) {
    const res = await call(auth, path);
    assert.equal(res.status, 400, path);
    assert.equal(res.location, null, path);
    assert.equal(res.json?.message, 'Invalid redirect address', path);
  }
  const web = await call(auth, '/send-verification-email', { headers: WEB, body: { email: 'redirect@example.test', callbackURL: '/dashboard' } });
  assert.equal(web.status, 200);
});
