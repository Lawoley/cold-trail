// COLD TRAIL worker — server-sponsored accounts.
// Identity: if GOOGLE_CLIENT_ID is configured and the client sends a
// Google ID token, the worker verifies it (RS256 signature against
// Google JWKS, aud, iss, exp) and derives the account from the verified
// `sub`. This is Google Sign-In, NOT zkLogin: the worker is custodial
// for the derived key and sponsors gas. When GOOGLE_CLIENT_ID is set,
// every write requires a verified Google token except guessing on the
// labelled sample hunt, so judges can play without signing in. The
// per-device account exists only for that sample exception (and for a
// local deployment with no Google client configured).
// Secrets live in Cloudflare env only. Never log them.
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction } from '@mysten/sui/transactions';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';

const CLOCK = '0x6';
const RANDOM = '0x8';
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const SAFE_ERROR = /^(bad |title$|clues$|commitment$|close time$|reveal deadline$|winners$|max entries$|guess$|answer$|salt$|clue$|method$|unknown route$|not a Cold Trail hunt$|hunt not found$|Google |sign in|slow down|action limit|would fail on-chain|tx failed|sample |challenge |already guessed)/;
function publicError(e) {
  const msg = String(e?.message ?? e);
  if (e instanceof HttpError) return { status: e.status, error: msg };
  if (/Google token|Google Sign-In|sign in/i.test(msg)) return { status: 401, error: 'Google sign-in required or expired. Sign in again.' };
  if (SAFE_ERROR.test(msg)) return { status: 400, error: msg.slice(0, 200) };
  return { status: 502, error: 'The chain request failed. Please retry.' };
}

function client() {
  return new SuiGrpcClient({ network: 'testnet', baseUrl: 'https://fullnode.testnet.sui.io:443' });
}

async function deriveKeypair(env, identity) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(env.MASTER_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const seed = new Uint8Array(await crypto.subtle.sign(
    'HMAC', key, new TextEncoder().encode('cold-trail:' + identity)));
  return Ed25519Keypair.fromSecretKey(seed);
}

// ---- Google ID token verification (developers.google.com/identity/
// gsi/web/guides/verify-google-id-token, checked 20 Dec 2026) ----
let jwksCache = { keys: null, at: 0 };
function b64urlToBytes(v) {
  const b64 = v.replace(/-/g, '+').replace(/_/g, '/')
    .padEnd(Math.ceil(v.length / 4) * 4, '=');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
async function verifyGoogleIdToken(env, token) {
  if (!env.GOOGLE_CLIENT_ID) throw new Error('Google Sign-In not configured');
  if (typeof token !== 'string' || token.length > 4096) throw new Error('bad Google token');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('bad Google token');
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  if (header.alg !== 'RS256' || !header.kid) throw new Error('bad Google token header');
  if (payload.aud !== env.GOOGLE_CLIENT_ID) throw new Error('Google token audience mismatch');
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(payload.iss)) {
    throw new Error('Google token issuer mismatch');
  }
  if (!(payload.exp > Date.now() / 1000)) throw new Error('Google token expired, sign in again');
  if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('Google token has no sub');
  if (!jwksCache.keys || Date.now() - jwksCache.at > 3600_000) {
    const r = await fetch('https://www.googleapis.com/oauth2/v3/certs');
    if (!r.ok) throw new Error('Google JWKS unavailable');
    jwksCache = { keys: (await r.json()).keys, at: Date.now() };
  }
  const jwk = jwksCache.keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('Google signing key not found');
  const key = await crypto.subtle.importKey('jwk', jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key,
    b64urlToBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) throw new Error('Google token signature invalid');
  return {
    sub: payload.sub,
    name: typeof payload.name === 'string' ? payload.name.slice(0, 80) : null,
    givenName: typeof payload.given_name === 'string' ? payload.given_name.slice(0, 40) : null,
    picture: typeof payload.picture === 'string' && payload.picture.startsWith('https://')
      ? payload.picture.slice(0, 300) : null,
  };
}

function sponsorKeypair(env) {
  return Ed25519Keypair.fromSecretKey(env.SPONSOR_KEY);
}

let gasCursor = Math.floor(Math.random() * 1024);
async function pickGasCoin(c, sponsorAddress, gasBudget) {
  const coins = [];
  let cursor;
  do {
    const page = await c.listCoins({ owner: sponsorAddress, limit: 100, cursor });
    coins.push(...(page.objects ?? []));
    cursor = page.hasNextPage ? page.cursor : null;
  } while (cursor && coins.length < 100);
  const usable = coins.filter((coin) => BigInt(coin.balance ?? 0) >= BigInt(gasBudget));
  if (!usable.length) return null;
  // Random start per isolate plus a rotating cursor spreads parallel
  // requests across the sponsor's split gas coins instead of colliding
  // on one coin object version.
  return usable[(gasCursor++) % usable.length];
}
async function executeOnce(env, senderKp, build, gasBudget = 30_000_000) {
  const c = client();
  const sponsor = sponsorKeypair(env);
  const tx = new Transaction();
  tx.setSender(senderKp.toSuiAddress());
  tx.setGasOwner(sponsor.toSuiAddress());
  tx.setGasBudget(gasBudget);
  const gasCoin = await pickGasCoin(c, sponsor.toSuiAddress(), gasBudget).catch(() => null);
  if (gasCoin) {
    tx.setGasPayment([{
      objectId: gasCoin.objectId, version: gasCoin.version, digest: gasCoin.digest,
    }]);
  }
  build(tx);
  const sim = await c.simulateTransaction({ transaction: tx, include: { effects: true } });
  const simTx = sim.Transaction ?? sim.FailedTransaction;
  const simStatus = simTx?.effects?.status;
  if (!(simStatus?.success || simStatus?.status === 'success')) {
    throw new Error('would fail on-chain: ' + JSON.stringify(simStatus?.error ?? simStatus).slice(0, 300));
  }
  const bytes = await tx.build({ client: c });
  const senderSig = (await senderKp.signTransaction(bytes)).signature;
  const sponsorSig = (await sponsor.signTransaction(bytes)).signature;
  const result = await c.executeTransaction({
    transaction: bytes,
    signatures: [senderSig, sponsorSig],
    include: { effects: true, events: true, objectTypes: true },
  });
  const txResult = result.Transaction ?? result.FailedTransaction;
  const st = txResult?.effects?.status;
  if (!txResult || !(st?.success || st?.status === 'success')) {
    throw new Error('tx failed: ' + JSON.stringify(txResult?.effects?.status ?? result).slice(0, 400));
  }
  await c.waitForTransaction({ digest: txResult.digest });
  return txResult;
}

// Idempotent retries: a transaction can land while its confirmation
// times out. Before any retry, and when a retry simulation aborts,
// ask the chain whether the intended effect already happened
// (opts.checkLanded). If it did, report that success instead of
// re-executing. Creates additionally carry a client request id cached
// per isolate, so a repeated POST returns the first hunt, not a second.
const idempotencyCache = new Map();
async function execute(env, senderKp, build, gasBudget = 30_000_000, opts = {}) {
  const maxAttempts = opts.noBlindRetry ? 3 : 10;
  let last;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0 && opts.checkLanded) {
      const landed = await opts.checkLanded().catch(() => null);
      if (landed) return landed;
    }
    try {
      return await executeOnce(env, senderKp, build, gasBudget);
    } catch (e) {
      last = e;
      const msg = String(e?.message ?? e);
      // Deterministic simulation aborts (double guess, late guess, host
      // guess) will never succeed on retry. But "already guessed" after
      // an earlier attempt means the first attempt landed: success.
      if (msg.startsWith('would fail on-chain')) {
        if (opts.checkLanded) {
          const landed = await opts.checkLanded().catch(() => null);
          if (landed) return landed;
        }
        throw e;
      }
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1) + Math.random() * 750));
    }
  }
  if (opts.checkLanded) {
    const landed = await opts.checkLanded().catch(() => null);
    if (landed) return landed;
  }
  throw last;
}
async function landedGuess(env, huntId, player) {
  const c = client();
  const obj = await c.getObject({ objectId: huntId, include: { json: true } });
  const players = obj.object?.json?.players ?? [];
  return players.includes(player)
    ? { digest: null, alreadyLanded: true } : null;
}
async function landedCreate(env, host, commitmentHex) {
  const c = client();
  const res = await c.listTransactions({
    filter: { sender: host }, limit: 20, order: 'descending',
    include: { events: true },
  });
  for (const item of res.transactions ?? []) {
    const tx = item.Transaction ?? item.FailedTransaction ?? item;
    for (const e of tx.events ?? []) {
      if (!e.eventType?.endsWith('::HuntCreated')) continue;
      if (e.packageId !== env.PACKAGE_ID) continue;
      const raw = e.json?.commitment;
      const bytes = Array.isArray(raw) ? raw
        : typeof raw === 'string'
          ? [...Uint8Array.from(atob(raw), (ch) => ch.charCodeAt(0))] : [];
      const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
      if (hex === commitmentHex) {
        return { digest: tx.digest ?? null, huntId: e.json.hunt, host,
          alreadyLanded: true, events: tx.events };
      }
    }
  }
  return null;
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function bad(msg) { return json({ error: msg }, 400); }

function validDevice(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9-]{16,80}$/.test(id);
}
function validId(id) {
  return typeof id === 'string' && /^0x[0-9a-fA-F]{64}$/.test(id);
}
function str(v, max) {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max;
}

async function chainNowMs(c) {
  try {
    const clock = await c.getObject({ objectId: CLOCK, include: { json: true } });
    return Number(clock.object?.json?.timestamp_ms ?? Date.now());
  } catch { return Date.now(); }
}

const finishedHuntCache = new Map();
export async function collectHuntEvents(c, packageId, huntId, state) {
  const cacheKey = packageId + ':' + huntId;
  if (state >= 2 && finishedHuntCache.has(cacheKey)) {
    return finishedHuntCache.get(cacheKey);
  }
  // Read only transactions that affected this hunt object. This starts
  // at the hunt's creation transaction regardless of how many package
  // events came before it, instead of paging the whole package.
  const events = [];
  let after;
  for (let page = 0; page < 20; page++) {
    const res = await c.listTransactions({
      filter: { affectedObject: huntId },
      limit: 100, order: 'ascending', include: { events: true },
      ...(after ? { after } : {}),
    });
    for (const item of res.transactions ?? []) {
      const tx = item.Transaction ?? item.FailedTransaction ?? item;
      for (const [eventIndex, e] of (tx.events ?? []).entries()) {
        const j = e.json ?? {};
        const hunt = typeof j.hunt === 'string' ? j.hunt : j.hunt?.id;
        if (hunt !== huntId || e.packageId !== packageId) continue;
        events.push({
          type: (e.eventType ?? '').split('::').pop(),
          digest: tx.digest ?? null,
          checkpoint: tx.checkpoint ?? null,
          eventIndex,
          json: j,
        });
      }
    }
    if (!res.hasNextPage || !res.endCursor) break;
    after = res.endCursor;
  }
  if (state >= 2 && events.some((e) => e.type === 'HuntCreated')) {
    finishedHuntCache.set(cacheKey, events);
  }
  return events;
}
async function huntState(env, huntId) {
  const c = client();
  const obj = await c.getObject({ objectId: huntId, include: { json: true } });
  if (obj.object?.type !== `${env.PACKAGE_ID}::cold_trail::Hunt`) {
    throw new Error('not a Cold Trail hunt');
  }
  const fields = obj.object?.json;
  if (!fields) throw new Error('hunt not found');
  const events = await collectHuntEvents(c, env.PACKAGE_ID, huntId, Number(fields.state));
  const guesses = events.filter((e) => e.type === 'GuessSubmitted')
    .map((e) => ({ player: e.json.player, guess: e.json.guess, digest: e.digest }));
  return {
    huntId, fields, guesses, events, packageId: env.PACKAGE_ID,
    chainNowMs: await chainNowMs(c),
  };
}

const actionBuckets = new Map();
function actionAllowed(identity, path) {
  const now = Date.now();
  const key = identity + ':' + path;
  const hits = (actionBuckets.get(key) ?? []).filter((t) => now - t < 3600_000);
  const cap = path === '/api/create' ? 10 : path === '/api/me' ? 120 : 60;
  if (hits.length >= cap) { actionBuckets.set(key, hits); return false; }
  hits.push(now);
  actionBuckets.set(key, hits);
  return true;
}
// ---- Sample-hunt abuse guard ----
// Preferred: Cloudflare Turnstile (set TURNSTILE_SITE_KEY plain +
// TURNSTILE_SECRET_KEY secret in Pages env; see TURNSTILE_SETUP.md).
// Until those keys exist, unauthenticated sample guesses must solve a
// server-signed proof-of-work challenge bound to hunt + device, pass a
// global daily cap (per isolate; no KV binding exists), a per-IP daily
// cap, and an on-chain reserve: unauthenticated guesses stop while 60
// slots remain, so a script can never fill the sample for judges.
const SAMPLE_DAILY_CAP_DEFAULT = 60;
const SAMPLE_RESERVE_SLOTS = 60;
const CHALLENGE_DIFFICULTY_BITS = 17;
const sampleDayBuckets = new Map();
const usedChallengeNonces = new Map();
function sampleCap(env) {
  const n = Number(env.SAMPLE_DAILY_CAP);
  return Number.isInteger(n) && n > 0 ? n : SAMPLE_DAILY_CAP_DEFAULT;
}
async function hmacHex(env, text) {
  const key = await crypto.subtle.importKey('raw',
    new TextEncoder().encode(env.MASTER_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key,
    new TextEncoder().encode(text)));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function issueSampleChallenge(env, huntId, deviceId) {
  if (env.TURNSTILE_SECRET_KEY && env.TURNSTILE_SITE_KEY) {
    return { mode: 'turnstile', siteKey: env.TURNSTILE_SITE_KEY };
  }
  const expiry = Date.now() + 5 * 60_000;
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  const payload = [expiry, nonce, huntId, deviceId].join('.');
  const sig = await hmacHex(env, 'cold-trail:sample-challenge:' + payload);
  return { mode: 'pow', challenge: payload + '.' + sig,
    difficultyBits: CHALLENGE_DIFFICULTY_BITS, expiresAt: expiry };
}
function leadingZeroBits(bytes) {
  let bits = 0;
  for (const b of bytes) {
    if (b === 0) { bits += 8; continue; }
    bits += Math.clz32(b) - 24;
    break;
  }
  return bits;
}
async function verifySampleGuard(env, request, body) {
  if (env.TURNSTILE_SECRET_KEY && env.TURNSTILE_SITE_KEY) {
    const token = body.turnstileToken;
    if (typeof token !== 'string' || !token) {
      throw new HttpError(403, 'sample challenge required, complete the check and retry');
    }
    const form = new FormData();
    form.append('secret', env.TURNSTILE_SECRET_KEY);
    form.append('response', token);
    const ip = request.headers.get('cf-connecting-ip');
    if (ip) form.append('remoteip', ip);
    const r = await fetch(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      { method: 'POST', body: form });
    const out = await r.json().catch(() => ({}));
    if (!out.success) {
      throw new HttpError(403, 'sample challenge failed, complete the check and retry');
    }
  } else {
    const parts = String(body.sampleChallenge ?? '').split('.');
    if (parts.length !== 5 || !Number.isInteger(body.sampleCounter)) {
      throw new HttpError(403, 'sample challenge required, retry from the hunt page');
    }
    const [expiry, nonce, huntId, deviceId, sig] = parts;
    if (huntId !== body.huntId || deviceId !== body.deviceId ||
        !(Number(expiry) > Date.now())) {
      throw new HttpError(403, 'sample challenge expired, retry from the hunt page');
    }
    const expected = await hmacHex(env,
      'cold-trail:sample-challenge:' + parts.slice(0, 4).join('.'));
    if (sig !== expected) {
      throw new HttpError(403, 'sample challenge invalid, retry from the hunt page');
    }
    if (usedChallengeNonces.has(nonce)) {
      throw new HttpError(403, 'sample challenge already used, retry from the hunt page');
    }
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(body.sampleChallenge + ':' + body.sampleCounter)));
    if (leadingZeroBits(digest) < CHALLENGE_DIFFICULTY_BITS) {
      throw new HttpError(403, 'sample challenge unsolved, retry from the hunt page');
    }
    usedChallengeNonces.set(nonce, Number(expiry));
    for (const [n, exp] of usedChallengeNonces) {
      if (exp < Date.now()) usedChallengeNonces.delete(n);
    }
  }
  // Caps, checked after the challenge so failures cost the caller work.
  const day = new Date().toISOString().slice(0, 10);
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  const globalKey = 'global:' + day;
  const ipKey = 'ip:' + day + ':' + ip;
  const globalCount = sampleDayBuckets.get(globalKey) ?? 0;
  const ipCount = sampleDayBuckets.get(ipKey) ?? 0;
  if (globalCount >= sampleCap(env) || ipCount >= 5) {
    throw new HttpError(429,
      'sample daily limit reached, sign in with Google or host your own hunt');
  }
  // On-chain reserve, the one truly global signal available.
  const c = client();
  const obj = await c.getObject({ objectId: body.huntId, include: { json: true } });
  const fields = obj.object?.json ?? {};
  const players = (fields.players ?? []).length;
  const maxEntries = Number(fields.max_entries ?? 300);
  if (players >= maxEntries) {
    throw new HttpError(409, 'sample hunt is full, sign in with Google or host your own hunt');
  }
  if (players >= maxEntries - SAMPLE_RESERVE_SLOTS) {
    throw new HttpError(409,
      'sample hunt is nearly full, sign in with Google or host your own hunt');
  }
  sampleDayBuckets.set(globalKey, globalCount + 1);
  sampleDayBuckets.set(ipKey, ipCount + 1);
  for (const k of sampleDayBuckets.keys()) {
    if (!k.includes(day)) sampleDayBuckets.delete(k);
  }
}
async function handleApi(request, env, url) {
  const pkg = env.PACKAGE_ID;
  if (url.pathname === '/api/health') {
    return json({ ok: true, packageId: pkg,
      auth: env.GOOGLE_CLIENT_ID ? 'google-sign-in-ready' : 'local-no-google' });
  }
  if (url.pathname === '/api/config' && request.method === 'GET') {
    return json({
      packageId: pkg,
      googleClientId: env.GOOGLE_CLIENT_ID ?? null,
      auth: env.GOOGLE_CLIENT_ID ? 'google-sign-in-ready' : 'local-no-google',
      sampleHuntId: env.SAMPLE_HUNT_ID ?? null,
      finishedHuntId: env.FINISHED_HUNT_ID ?? null,
      turnstileSiteKey: env.TURNSTILE_SITE_KEY ?? null,
      sampleGuard: env.TURNSTILE_SECRET_KEY && env.TURNSTILE_SITE_KEY
        ? 'turnstile' : 'pow-challenge',
      sampleDailyCap: sampleCap(env),
      chainNowMs: await chainNowMs(client()),
    });
  }
  if (url.pathname === '/api/sample-challenge' && request.method === 'GET') {
    const huntId = url.searchParams.get('huntId');
    const deviceId = url.searchParams.get('deviceId');
    if (!validId(huntId) || huntId !== env.SAMPLE_HUNT_ID ||
        !validDevice(deviceId)) return bad('bad challenge request');
    return json(await issueSampleChallenge(env, huntId, deviceId));
  }
  if (url.pathname === '/api/hunt' && request.method === 'GET') {
    const id = url.searchParams.get('id');
    if (!validId(id)) return bad('bad hunt id');
    return json(await huntState(env, id));
  }
  if (request.method !== 'POST') return bad('method');
  const body = await request.json().catch(() => null);
  if (!body || !validDevice(body.deviceId)) return bad('bad device id');
  const sampleGuess = url.pathname === '/api/guess' &&
    env.SAMPLE_HUNT_ID && body.huntId === env.SAMPLE_HUNT_ID;
  let identity = body.deviceId;
  let authKind = 'sample-device';
  let profile = null;
  if (body.googleIdToken) {
    profile = await verifyGoogleIdToken(env, body.googleIdToken);
    identity = 'google:' + profile.sub;
    authKind = 'google-sign-in';
  } else if (env.GOOGLE_CLIENT_ID && !sampleGuess) {
    throw new HttpError(401, 'Google sign-in required');
  }
  if (!actionAllowed(identity, url.pathname)) {
    throw new HttpError(429, 'action limit reached for this account, try later');
  }
  const kp = await deriveKeypair(env, identity);
  const me = kp.toSuiAddress();

  if (url.pathname === '/api/me') return json({ address: me, auth: authKind, profile });

  if (url.pathname === '/api/create') {
    const { title, clues, commitment, closeMs, revealDeadlineMs, winnerCount } = body;
    const maxEntries = body.maxEntries ?? 300;
    if (!str(title, 120)) return bad('title');
    if (!Array.isArray(clues) || clues.length < 1 || clues.length > 5 ||
        !clues.every((c) => str(c, 500))) return bad('clues');
    if (!Array.isArray(commitment) || commitment.length !== 32 ||
        !commitment.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) return bad('commitment');
    const now = Date.now();
    if (!(closeMs > now && closeMs < now + 14 * 86400e3)) return bad('close time');
    if (!(revealDeadlineMs > closeMs && revealDeadlineMs < closeMs + 14 * 86400e3)) return bad('reveal deadline');
    if (!Number.isInteger(winnerCount) || winnerCount < 1 || winnerCount > 50) return bad('winners');
    if (!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 300) return bad('max entries');
    const requestId = typeof body.createRequestId === 'string' &&
      /^[a-zA-Z0-9-]{16,80}$/.test(body.createRequestId)
      ? identity + ':' + body.createRequestId : null;
    if (requestId && idempotencyCache.has(requestId)) {
      return json(idempotencyCache.get(requestId));
    }
    const commitmentHex = commitment
      .map((b) => b.toString(16).padStart(2, '0')).join('');
    const res = await execute(env, kp, (tx) => {
      tx.moveCall({
        target: `${pkg}::cold_trail::create_hunt`,
        arguments: [
          tx.pure.string(title),
          tx.pure.vector('string', clues),
          tx.pure.vector('u8', commitment),
          tx.pure.u64(closeMs),
          tx.pure.u64(revealDeadlineMs),
          tx.pure.u64(winnerCount),
          tx.pure.u64(maxEntries),
          tx.object(CLOCK),
        ],
      });
    }, 30_000_000, { noBlindRetry: true,
      checkLanded: () => landedCreate(env, me, commitmentHex) });
    const created = (res.events ?? []).find((e) => e.eventType?.endsWith('::HuntCreated'));
    const huntId = res.huntId ?? created?.json?.hunt;
    const out = { digest: res.digest, huntId, host: me,
      ...(res.alreadyLanded ? { alreadyLanded: true } : {}) };
    if (requestId) {
      idempotencyCache.set(requestId, out);
      if (idempotencyCache.size > 500) {
        idempotencyCache.delete(idempotencyCache.keys().next().value);
      }
    }
    return json(out);
  }

  if (!validId(body.huntId)) return bad('bad hunt id');
  const huntId = body.huntId;

  if (url.pathname === '/api/clue') {
    if (!str(body.clue, 500)) return bad('clue');
    const res = await execute(env, kp, (tx) => {
      tx.moveCall({ target: `${pkg}::cold_trail::add_clue`,
        arguments: [tx.object(huntId), tx.pure.string(body.clue), tx.object(CLOCK)] });
    });
    return json({ digest: res.digest });
  }
  if (url.pathname === '/api/guess') {
    if (!str(body.guess, 200)) return bad('guess');
    if (sampleGuess && authKind !== 'google-sign-in') {
      await verifySampleGuard(env, request, body);
    }
    const res = await execute(env, kp, (tx) => {
      tx.moveCall({ target: `${pkg}::cold_trail::submit_guess`,
        arguments: [tx.object(huntId), tx.pure.string(body.guess), tx.object(CLOCK)] });
    }, 30_000_000, { checkLanded: () => landedGuess(env, huntId, me) });
    return json({ digest: res.digest, player: me,
      ...(res.alreadyLanded ? { alreadyLanded: true } : {}) });
  }
  if (url.pathname === '/api/reveal') {
    if (!str(body.answer, 200)) return bad('answer');
    if (!Array.isArray(body.salt) || body.salt.length !== 32 ||
        !body.salt.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) return bad('salt');
    const res = await execute(env, kp, (tx) => {
      tx.moveCall({ target: `${pkg}::cold_trail::reveal`,
        arguments: [tx.object(huntId), tx.pure.string(body.answer),
          tx.pure.vector('u8', body.salt), tx.object(CLOCK)] });
    }, 300_000_000);
    return json({ digest: res.digest });
  }
  if (url.pathname === '/api/void') {
    const res = await execute(env, kp, (tx) => {
      tx.moveCall({ target: `${pkg}::cold_trail::void_hunt`,
        arguments: [tx.object(huntId), tx.object(CLOCK)] });
    });
    return json({ digest: res.digest });
  }
  if (url.pathname === '/api/draw') {
    const res = await execute(env, kp, (tx) => {
      tx.moveCall({ target: `${pkg}::cold_trail::draw`,
        arguments: [tx.object(huntId), tx.object(RANDOM)] });
    }, 300_000_000);
    return json({ digest: res.digest });
  }
  return bad('unknown route');
}

// Best-effort per-IP rate limit (per isolate). Simulation precheck is
// the main anti-drain defence: doomed transactions never get signed.
const buckets = new Map();
function rateLimit(request) {
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  const now = Date.now();
  const hits = (buckets.get(ip) ?? []).filter((t) => now - t < 60_000);
  hits.push(now);
  buckets.set(ip, hits);
  return hits.length <= 40;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      const origin = request.headers.get('origin');
      if (origin && new URL(origin).host !== url.host) {
        return json({ error: 'bad origin' }, 403);
      }
      if (request.method === 'POST' &&
          !(request.headers.get('content-type') ?? '').includes('application/json')) {
        return json({ error: 'content-type must be application/json' }, 415);
      }
      if (!rateLimit(request)) return json({ error: 'slow down' }, 429);
      try {
        return await handleApi(request, env, url);
      } catch (e) {
        const pub = publicError(e);
        return json({ error: pub.error }, pub.status);
      }
    }
    const response = await env.ASSETS.fetch(request);
    if (url.pathname === '/' || /\.(?:html|css|js)$/.test(url.pathname)) {
      const headers = new Headers(response.headers);
      headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
    return response;
  },
};
