// COLD TRAIL frontend. Vanilla, no build step, readable source.
// Normalisation: ASCII only, matching the Move contract exactly.
// Lowercase, drop every character that is not a-z, 0-9 or whitespace,
// collapse whitespace, trim. The contract re-normalizes guesses at
// reveal and refuses an unnormalized revealed answer.
function normalize(s) {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ').trim();
}
function asciiWarning(raw) {
  const dropped = [...String(raw ?? '')].filter((c) => c.charCodeAt(0) > 127);
  return dropped.length
    ? ' Note: non-ASCII characters (' + [...new Set(dropped)].join(' ') +
      ') are dropped before matching, so this counts as "' + normalize(raw) + '".'
    : '';
}
function bytesFrom(v) {
  if (Array.isArray(v)) return new Uint8Array(v);
  if (typeof v === 'string') {
    try { return Uint8Array.from(atob(v), (c) => c.charCodeAt(0)); }
    catch { return new Uint8Array(); }
  }
  return new Uint8Array();
}
function hostRecord(id) {
  try { return JSON.parse(localStorage.getItem('ct-host-' + id) || 'null'); }
  catch { return null; }
}
const $ = (sel, el = document) => el.querySelector(sel);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a) => a ? a.slice(0, 8) + '…' + a.slice(-6) : '';
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const explorer = (digest) => `https://suiscan.xyz/testnet/tx/${digest}`;
const explorerObj = (id) => `https://suiscan.xyz/testnet/object/${id}`;

async function api(path, body) {
  let r;
  try {
    r = await fetch(path, body ? {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...Auth.payload(), ...body }),
    } : undefined);
  } catch {
    throw new Error(navigator.onLine === false
      ? 'You are offline. Reconnect, then try again. Nothing was sent.'
      : 'The trail went cold reaching the server. Check your connection and retry.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && Auth.payload().googleIdToken) {
      sessionStorage.removeItem('ct-google-id-token');
      throw new Error('Your Google sign-in expired. Sign in again, then retry.');
    }
    throw new Error(j.error || ('Request failed (HTTP ' + r.status + '). Retry in a moment.'));
  }
  return j;
}
function loading(text) {
  app.setAttribute('aria-busy', 'true');
  app.innerHTML = `${brand(true)}<p class="lede loading" role="status">${esc(text)}</p>`;
}
function errorState(message, retryHash) {
  app.removeAttribute('aria-busy');
  app.innerHTML = `${brand(true)}<div class="err" role="alert"><b>That did not load.</b><br>${esc(message)}</div>
  <button class="btn" type="button" data-retry>Try again</button>
  <a class="btn ghost" href="#/">Back home</a>`;
  const b = $('[data-retry]');
  if (b) b.addEventListener('click', () => { b.disabled = true; route(); }, { once: true });
}
// Domain-separated, length-prefixed commitment (matches Move v3):
// sha256("cold-trail:v3" || u64le(len(answer)) || answer || salt32)
function commitmentPreimage(answer, salt) {
  const a = new TextEncoder().encode(answer);
  const len = new Uint8Array(8);
  new DataView(len.buffer).setBigUint64(0, BigInt(a.length), true);
  return new Uint8Array([...new TextEncoder().encode('cold-trail:v3'),
    ...len, ...a, ...salt]);
}
async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}
let navDepth=0;
function navigate(hash){ if(location.hash===hash){route();return;} navDepth++; history.pushState({ct:navDepth},'',hash); route(); }
function goBack(){ if(navDepth>0||history.state?.ct>0){history.back();}else{navigate('#/');} }
function brand(back=false) {
  return `${back?'<button class="back" type="button" data-back aria-label="Go back">← Back</button>':''}<div class="brand"><img src="logo.png" alt="Cold Trail logo">
    <div><b>COLD TRAIL</b><small>Follow the tracks. Prove it was fair.</small></div>
    <a class="brand-trail" href="#/trail">Your trail</a></div>`;
}
function footprints(n) {
  const t = $('#tracks');
  t.innerHTML = Array.from({ length: 6 }, (_, i) =>
    `<span class="${i < n ? 'on' : ''}" style="margin-left:${i % 2 ? 16 : 0}px"></span>`).join('');
}
let timer = null;
let chainOffsetMs = 0; // chainNow - deviceNow, set from worker Clock read
function chainNow() { return Date.now() + chainOffsetMs; }
function countdown(el, targetMs, doneText) {
  clearInterval(timer);
  const tick = () => {
    const left = targetMs - chainNow();
    if (left <= 0) { el.textContent = doneText; clearInterval(timer); return; }
    const s = Math.floor(left / 1000);
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600),
      m = Math.floor(s % 3600 / 60), sec = s % 60;
    el.textContent = (d ? d + 'd ' : '') +
      [h, m, sec].map((v) => String(v).padStart(2, '0')).join(':');
  };
  tick(); timer = setInterval(tick, 1000);
}
function fmtTime(ms) {
  return new Date(Number(ms)).toLocaleString(undefined,
    { weekday: 'short', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' });
}

// ---------------- home ----------------
async function home() {
  document.body.classList.remove('space');
  footprints(3);
  loading('Following the tracks…');
  const cfg = await Auth.config().catch(() => ({}));
  const demo = cfg.sampleHuntId || null;
  let sample = null, sampleError = null;
  if (demo) { try { sample = await api('/api/hunt?id=' + demo); } catch (e) { sampleError = e.message; } }
  app.removeAttribute('aria-busy');
  const f = sample?.fields || {};
  if (sample?.chainNowMs) chainOffsetMs = Number(sample.chainNowMs) - Date.now();
  const players = f.players ?? [];
  const clues = f.clues ?? [];
  const stateName = ['Live now','Revealed','Drawn','Voided'][Number(f.state ?? 0)];
  const sampleOpen = Number(f.state ?? 0) === 0 && chainNow() < Number(f.close_ms || 0);
  const sampleFull = players.length >= Number(f.max_entries || 300);
  const finished = cfg.finishedHuntId || null;
  app.innerHTML = `${brand()}
  <section class="hero">
    <div class="hero-scene" aria-hidden="true">
      <span class="moon"></span>
      <span class="ridge r1"></span><span class="ridge r2"></span>
      <span class="hero-track t1"></span><span class="hero-track t2"></span>
      <span class="hero-track t3"></span><span class="hero-track t4"></span>
      <span class="hero-track t5"></span>
    </div>
    <p class="kicker">Welcome to Cold Trail</p>
    <h1>Follow the tracks.<br><em>Prove it was fair.</em></h1>
    <p class="lede">A riddle hunt for communities. The host seals the answer on Sui before anyone plays. Players lock one guess each. The contract checks every guess and draws the winners in the open.</p>
    <div class="hero-actions">
      <a class="btn primary" href="#/create">Host a hunt</a>
      <button class="btn secondary" type="button" data-scroll-sample>Try the live sample</button>
    </div>
    <ul class="hero-points">
      <li>No wallet to play</li><li>Answer sealed first</li><li>Winners drawn on chain</li>
    </ul>
  </section>

  <section class="sim" aria-label="Interactive demo of how Cold Trail works">
    <div class="section-head">
      <div><p class="kicker">Try the idea</p><h2>Fair, in three moves</h2></div>
      <span class="sim-badge">Demo</span>
    </div>
    <ol class="sim-steps">
      <li class="on" data-sim-node="0"><span>1</span>Seal</li>
      <li data-sim-node="1"><span>2</span>Track</li>
      <li data-sim-node="2"><span>3</span>Reveal</li>
    </ol>
    <div class="sim-panel" data-sim-panel="0">
      <p class="sim-label">The host's riddle</p>
      <p class="sim-riddle">“I fall from the sky, cover the trail, and melt when the sun finds me. What am I?”</p>
      <div class="seal-box" data-seal-box><span>Answer</span><b data-seal-value>not sealed yet</b></div>
      <button class="btn primary wide" type="button" data-sim-seal>Seal the answer</button>
      <p class="sim-note">On the real hunt this seal is written to Sui before the first guess. The host cannot swap the answer later.</p>
    </div>
    <div class="sim-panel" data-sim-panel="1" hidden>
      <p class="sim-label">Your one guess</p>
      <p class="sim-riddle">The answer is sealed. Now track it.</p>
      <label class="sr-only" for="sim-guess">Your guess</label>
      <input id="sim-guess" data-sim-guess maxlength="40" placeholder="Type your guess" autocomplete="off">
      <button class="btn primary wide" type="button" data-sim-lock>Lock my guess</button>
      <p class="sim-note">Every player gets one guess. No wallet, no entry fee, no second chances.</p>
    </div>
    <div class="sim-panel" data-sim-panel="2" hidden>
      <p class="sim-label">Reveal and draw</p>
      <div class="seal-box"><span>Sealed answer</span><b>snow</b></div>
      <div class="seal-box"><span>Your guess</span><b data-sim-your-guess></b></div>
      <p class="sim-result" data-sim-result aria-live="polite"></p>
      <div class="draw-box" data-draw-box hidden><span>Drawing winners</span><b data-draw-name>…</b></div>
      <button class="btn primary wide" type="button" data-sim-reveal>Reveal and draw</button>
      <button class="btn ghost" type="button" data-sim-reset hidden>Run it again</button>
      <p class="sim-note">The contract checks the guesses itself, then Sui randomness draws the winners. Nobody hand-picks them.</p>
    </div>
  </section>

  <section class="paths" aria-label="Choose what to do">
    <a class="path-card host" href="#/create">
      <span class="path-icon" aria-hidden="true">⚑</span>
      <span class="kicker">Host</span>
      <b>Start a new hunt</b>
      <span class="path-text">Write the riddle, seal the answer, share one link with your community.</span>
      <span class="path-cta">Host a hunt <span aria-hidden="true">→</span></span>
    </a>
    <button class="path-card play" type="button" data-scroll-sample>
      <span class="path-icon" aria-hidden="true">◉</span>
      <span class="kicker">Play</span>
      <b>Join a hunt</b>
      <span class="path-text">Follow the clues, lock your one guess, wait for the reveal and draw.</span>
      <span class="path-cta">See the live sample <span aria-hidden="true">↓</span></span>
    </button>
  </section>


  ${demo ? `<section class="sample-intro" id="sample-hunt">
    <p class="kicker">Live on Sui testnet</p>
    <h2>One hunt, already running</h2>
    <p>This sample is real testnet data, not a mock-up. Join it to feel the player side.</p>
  </section>` : ''}
  ${demo && !sample ? `<article class="live-hunt"><div class="live-top"><span>Sample hunt</span></div>
    <h2>The sample could not load</h2>
    <p class="live-clue">${esc(sampleError || 'No sample hunt is configured right now.')}</p>
    <div class="actions"><button class="btn primary" type="button" data-retry-home>Try again</button></div></article>`
  : demo ? `<article class="live-hunt">
    <div class="live-top"><span class="live-dot"></span><span>${esc(stateName)} · sample hunt</span><span>${players.length} tracking</span></div>
    <h2>${esc(f.title || 'The sample hunt')}</h2>
    <p class="live-clue"><small>First clue</small>${esc(clues[0] || 'No clue has dropped yet.')}</p>
    <div class="live-meta">
      <span><small>Closes in</small><b id="home-cd">--:--</b></span>
      <span><small>Winners</small><b>${esc(f.winner_count ?? 1)}</b></span>
      <span><small>Answer</small><b>Sealed on Sui</b></span>
    </div>
    <div class="actions"><a class="btn primary" href="#/hunt/${esc(demo)}">${sampleFull ? 'Sample full, view it' : sampleOpen ? 'Join this hunt' : 'View this hunt'}</a></div>
    ${finished ? `<p class="fineprint center"><a href="#/hunt/${esc(finished)}">See a finished hunt</a> · <a href="#/verify/${esc(finished)}">Verify it yourself</a></p>` : ''}
  </article>` : ''}

  <section class="proof" aria-label="Proof it works">
    <div><b>300</b><span>players in the scale test, drawn on chain</span></div>
    <div><b>1</b><span>guess each, checked by the contract</span></div>
    <div><b>0</b><span>winners the host can hand-pick</span></div>
  </section>
  <p class="fineprint">Honest limits: guesses are public on testnet today, and accounts are custodial. Sign-in appears only when you lock a guess or host, never as a wall before the hunt.</p>`;


  // Interactive fairness demo (client-side only, clearly labelled).
  const simGo = (n) => {
    document.querySelectorAll('[data-sim-panel]').forEach((el) => { el.hidden = Number(el.dataset.simPanel) !== n; });
    document.querySelectorAll('[data-sim-node]').forEach((el) => el.classList.toggle('on', Number(el.dataset.simNode) <= n));
  };
  const sealBtn = $('[data-sim-seal]');
  if (sealBtn) sealBtn.addEventListener('click', () => {
    const out = $('[data-seal-value]'); const box = $('[data-seal-box]');
    sealBtn.disabled = true; box.classList.add('sealing');
    const chars = '0123456789abcdef'; let ticks = 0;
    const iv = setInterval(() => {
      out.textContent = '0x' + Array.from({length: 16}, () => chars[Math.floor(Math.random() * 16)]).join('') + '…';
      if (++ticks > 14) { clearInterval(iv); out.textContent = '0x8f3a…c41d sealed'; box.classList.remove('sealing'); box.classList.add('sealed'); setTimeout(() => simGo(1), 650); }
    }, 55);
  });
  const lockBtn = $('[data-sim-lock]');
  if (lockBtn) lockBtn.addEventListener('click', () => {
    const v = ($('[data-sim-guess]').value || '').trim();
    if (!v) { $('[data-sim-guess]').focus(); return; }
    $('[data-sim-your-guess]').textContent = v;
    simGo(2);
  });
  const revealBtn = $('[data-sim-reveal]');
  if (revealBtn) revealBtn.addEventListener('click', () => {
    revealBtn.disabled = true;
    const guess = ($('[data-sim-your-guess]').textContent || '').trim().toLowerCase().replace(/[^a-z0-9 ]/g, '');
    const correct = guess === 'snow';
    $('[data-sim-result]').textContent = correct
      ? 'Correct. Your guess matches the sealed answer, so you are in the draw.'
      : 'Not this time. The sealed answer was snow, so the draw runs without you.';
    const drawBox = $('[data-draw-box]'); const drawName = $('[data-draw-name]');
    drawBox.hidden = false;
    const names = correct ? ['Maya', 'You', 'Tunde', 'You', 'Ada', 'You'] : ['Maya', 'Tunde', 'Ada', 'Maya', 'Tunde'];
    let i = 0;
    const iv = setInterval(() => {
      drawName.textContent = names[i % names.length]; i++;
      if (i > 11) { clearInterval(iv); drawName.textContent = correct ? 'You win' : 'Maya wins'; drawBox.classList.add('done'); $('[data-sim-reset]').hidden = false; }
    }, 130);
  });
  const resetBtn = $('[data-sim-reset]');
  if (resetBtn) resetBtn.addEventListener('click', () => home());
  document.querySelectorAll('[data-scroll-sample]').forEach((el) => el.addEventListener('click', () => $('#sample-hunt')?.scrollIntoView({ behavior: 'smooth', block: 'start' })));
  const ss = null;
  if (ss) ss.addEventListener('click', () => $('#sample-hunt')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  const rh = $('[data-retry-home]');
  if (rh) rh.addEventListener('click', () => { rh.disabled = true; home(); }, { once: true });
  if (demo && sample && f.close_ms) countdown($('#home-cd'), Number(f.close_ms), 'closed');
}

// ---------------- create ----------------
function create() {
  footprints(2);
  const in30 = new Date(Date.now() + 30 * 60000);
  const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString().slice(0, 16);
  app.innerHTML = `${brand(true)}
  <h1>Host a hunt</h1>
  <p class="lede">Your answer is sealed on Sui the moment you publish.
  Keep the recovery file safe: without the salt, nobody can reveal.</p>
  <div class="context-auth"><span id="auth-label">Sign-in is requested only when you publish.</span><div id="google-signin"></div></div>
  <details class="card"><summary>Restore a hunt from a recovery file</summary>
  <p class="lede">Lost this device or browser? Load the recovery JSON you
  downloaded when you created the hunt.</p>
  <input type="file" id="recovery-file" accept="application/json,.json">
  <div id="recovery-err" aria-live="polite"></div></details>
  <form id="create-form" class="card">
    <label for="f-title">Hunt title</label>
    <input id="f-title" name="title" required maxlength="120" placeholder="Where does the yeti sleep?">
    <label for="f-clue1">Clue 1</label>
    <textarea id="f-clue1" name="clue1" required maxlength="500" rows="2" placeholder="Follow the ember prints past the frozen falls…"></textarea>
    <label for="f-clue2">Clue 2 <small>optional, drop it now or later</small></label>
    <textarea id="f-clue2" name="clue2" maxlength="500" rows="2"></textarea>
    <label for="f-answer">The answer <small>sealed, never sent in plain text. Letters, digits and spaces; the contract reveals only the normalized form</small></label>
    <input id="f-answer" name="answer" required maxlength="200" autocomplete="off" placeholder="ice cave">
    <div class="row">
      <div><label for="f-close">Guesses close</label>
      <input id="f-close" name="close" type="datetime-local" required value="${local(in30)}"></div>
      <div><label for="f-winners">Winners</label>
      <input id="f-winners" name="winners" type="number" min="1" max="50" value="3" required></div>
    </div>
    <label for="f-reveal">Reveal deadline <small>after this, anyone can void the hunt</small></label>
    <input id="f-reveal" name="reveal" type="datetime-local" required value="${local(new Date(Date.now() + 90 * 60000))}">
    <div id="create-err" aria-live="polite"></div>
    <button class="btn" type="submit">Seal it and publish</button>
  </form>`;
  Auth.label().then((t) => { const el = $('#auth-label'); if (el) el.textContent = t; });
  Auth.renderSignIn($('#google-signin'), () => {
    Auth.label().then((t) => { const el = $('#auth-label'); if (el) el.textContent = t; });
  });
  // Draft survives refresh / sign-in round trip (answer never stored).
  try {
    const draft = JSON.parse(sessionStorage.getItem('ct-create-draft') || 'null');
    if (draft) for (const k of ['title','clue1','clue2','close','reveal','winners']) {
      const el = $('#create-form').elements[k]; if (el && draft[k]) el.value = draft[k];
    }
  } catch {}
  $('#create-form').addEventListener('input', (e) => {
    const fd = new FormData(e.currentTarget); const d = {};
    for (const k of ['title','clue1','clue2','close','reveal','winners']) d[k] = fd.get(k);
    try { sessionStorage.setItem('ct-create-draft', JSON.stringify(d)); } catch {}
  });
  $('#recovery-file').addEventListener('change', (e) => restoreRecovery(e.target.files[0], $('#recovery-err')));
  $('#create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const btn = e.target.querySelector('button');
    btn.disabled = true; btn.textContent = 'Sealing on Sui…';
    try {
      const answer = normalize(f.get('answer'));
      if (!answer) throw new Error('Answer is empty after normalising.');
      if (asciiWarning(f.get('answer'))) {
        throw new Error('Use ASCII letters, digits and spaces only.' + asciiWarning(f.get('answer')));
      }
      const salt = crypto.getRandomValues(new Uint8Array(32));
      const preimage = commitmentPreimage(answer, salt);
      const commitment = await sha256(preimage);
      const clues = [f.get('clue1'), f.get('clue2')].map((c) => c.trim()).filter(Boolean);
      const commitmentHex = hex(commitment);
      let createRequestId = localStorage.getItem('ct-create-' + commitmentHex);
      if (!createRequestId) {
        createRequestId = 'req-' + crypto.randomUUID();
        localStorage.setItem('ct-create-' + commitmentHex, createRequestId);
      }
      const res = await api('/api/create', {
        createRequestId,
        title: f.get('title').trim(), clues,
        commitment: [...commitment],
        closeMs: new Date(f.get('close')).getTime(),
        revealDeadlineMs: new Date(f.get('reveal')).getTime(),
        winnerCount: Number(f.get('winners')),
      });
      const record = { version: 3, huntId: res.huntId, answer, salt: [...salt], digest: res.digest };
      sessionStorage.removeItem('ct-create-draft');
      localStorage.setItem('ct-host-' + res.huntId, JSON.stringify(record));
      downloadRecovery(record);
      navigate('#/hunt/' + res.huntId);
    } catch (err) {
      $('#create-err').innerHTML = `<div class="err">${esc(err.message)}</div>`;
      btn.disabled = false; btn.textContent = 'Seal it and publish';
    }
  });
}
async function restoreRecovery(file, errEl) {
  try {
    if (!file) return;
    const rec = JSON.parse(await file.text());
    const salt = Array.isArray(rec.salt) ? rec.salt
      : (typeof rec.saltHex === 'string'
        ? [...Uint8Array.from(rec.saltHex.match(/../g) ?? [], (h) => parseInt(h, 16))]
        : null);
    if (!/^0x[0-9a-fA-F]{64}$/.test(rec.huntId ?? '') ||
        typeof rec.answer !== 'string' || !salt || salt.length !== 32 ||
        !salt.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
      throw new Error('That is not a Cold Trail recovery file.');
    }
    const record = { version: rec.version ?? 3, huntId: rec.huntId,
      answer: normalize(rec.answer), salt, digest: rec.digest ?? null };
    localStorage.setItem('ct-host-' + rec.huntId, JSON.stringify(record));
    navigate('#/hunt/' + rec.huntId);
  } catch (err) {
    if (errEl) errEl.innerHTML = `<div class="err">${esc(err.message)}</div>`;
  }
}
function downloadRecovery(record) {
  const blob = new Blob([JSON.stringify({
    warning: 'Keep private. Anyone with this file and your device can reveal the hunt.',
    ...record, saltHex: hex(record.salt),
  }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'cold-trail-recovery-' + record.huntId.slice(2, 10) + '.json';
  a.click(); URL.revokeObjectURL(a.href);
}

// Sample guesses without sign-in pass an abuse guard: Turnstile when
// configured, otherwise a short server-signed proof-of-work.
async function solveSampleGuard(huntId, btn) {
  const deviceId = Auth.deviceId();
  const r = await fetch('/api/sample-challenge?huntId=' +
    encodeURIComponent(huntId) + '&deviceId=' + encodeURIComponent(deviceId));
  const ch = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(ch.error || 'Sample check unavailable.');
  if (ch.mode === 'turnstile') {
    const token = window.__ctTurnstileToken;
    if (!token) throw new Error('Complete the sample check above, then lock your guess.');
    return { turnstileToken: token };
  }
  if (btn) btn.textContent = 'Quick sample check…';
  const enc = new TextEncoder();
  for (let counter = 0; ; counter++) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',
      enc.encode(ch.challenge + ':' + counter)));
    let bits = 0;
    for (const b of digest) {
      if (b === 0) { bits += 8; continue; }
      bits += Math.clz32(b) - 24; break;
    }
    if (bits >= ch.difficultyBits) {
      return { sampleChallenge: ch.challenge, sampleCounter: counter };
    }
  }
}
async function renderTurnstile(el) {
  if (!el) return;
  const cfg = await Auth.config().catch(() => ({}));
  if (cfg.sampleGuard !== 'turnstile' || !cfg.turnstileSiteKey) return;
  const s = document.createElement('script');
  s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
  s.async = true;
  s.onload = () => {
    if (window.turnstile) {
      window.turnstile.render(el, { sitekey: cfg.turnstileSiteKey,
        callback: (token) => { window.__ctTurnstileToken = token; } });
    }
  };
  document.head.appendChild(s);
}

// ---------------- hunt ----------------
// Reveal/draw may land on-chain even when the API call errors (timeout
// after confirmation). On error, re-read chain state: if it advanced,
// show the real result instead of a false failure.
async function refreshIfLanded(id, fromState) {
  try {
    const fresh = await api('/api/hunt?id=' + id);
    if (Number(fresh.fields.state) > fromState) { await hunt(id); return true; }
  } catch { /* fall through to the original error */ }
  return false;
}

async function hunt(id, spaceMode = false) {
  document.body.classList.toggle('space', spaceMode);
  loading('Following the tracks…');
  let data;
  try { data = await api('/api/hunt?id=' + id); }
  catch (e) { errorState(e.message); return; }
  app.removeAttribute('aria-busy');
  const f = data.fields;
  const state = Number(f.state);
  const players = f.players ?? [];
  const correct = f.correct ?? [];
  const winners = f.winners ?? [];
  const answer = f.answer?.vec?.[0] ?? f.answer ?? null;
  const commitment = hex(bytesFrom(f.commitment));
  const myGuess = localStorage.getItem('ct-guess-' + id);
  const cfg = await Auth.config().catch(() => ({}));
  const isSample = cfg.sampleHuntId === id;
  const maxEntries = Number(f.max_entries || 300);
  const huntFull = players.length >= maxEntries;
  const sampleReserved = isSample && !Auth.payload().googleIdToken &&
    players.length >= maxEntries - 60;
  const hostRec = hostRecord(id);
  const isHost = !!hostRec;
  if (data.chainNowMs) chainOffsetMs = Number(data.chainNowMs) - Date.now();
  footprints(Math.min(6, (f.clues ?? []).length + players.length));
  const stateName = ['Open', 'Revealed', 'Drawn', 'Voided'][state];
  app.innerHTML = `${brand(true)}
  <div class="meta"><span class="pill ember">${stateName}</span>
    <span class="pill">${players.length} tracker${players.length === 1 ? '' : 's'}</span>
    <span class="pill">${esc(f.winner_count)} winner${Number(f.winner_count) === 1 ? '' : 's'}</span>
    ${isHost ? '<span class="pill">You host this hunt</span>' : ''}</div>
  <h1>${esc(f.title)}</h1>
  ${(f.clues ?? []).length ? (f.clues ?? []).map((c, i) =>
    `<div class="clue"><small>Clue ${i + 1}</small><p>${esc(c)}</p></div>`).join('')
    : '<div class="clue"><small>Clues</small><p>No clue has dropped yet.</p></div>'}
  ${state === 0 ? `<div class="hunt-status"><span>Guesses close <b class="count" id="cd">--:--</b></span><span>${fmtTime(f.close_ms)}</span></div>
    <p class="fineprint">Reveal by ${fmtTime(f.reveal_deadline_ms)}. Times follow Sui chain time.</p>` : ''}
  ${state >= 1 && answer ? `<div class="ice">
      <div class="seal">The seal is broken</div>
      <div class="answer">${esc(answer)}</div>
      <div class="lede">${correct.length} tracker${correct.length === 1 ? '' : 's'} found the trail</div>
    </div>` : ''}
  ${state === 3 ? `<div class="err">This hunt was voided. The host did not reveal before the deadline, so nobody could be picked as a winner from a rigged reveal.</div>` : ''}
  ${winners.length ? `<div class="card"><h2 style="margin-top:0">Winners</h2>
    ${winners.map((w) => `<div class="winner"><span class="fp"></span>
      <span class="mono">${esc(w)}</span></div>`).join('')}
    <button class="btn ghost" id="share">Share result card</button></div>` : ''}
  <div id="action"></div>
  <div class="card">
    <b>Sealed commitment</b>
    <p class="mono">${esc(commitment)}</p>
    <p class="lede">Published before the first guess. The reveal must hash to
    exactly this, or the contract refuses it.</p>
    <button class="btn ghost" id="share-link" type="button">Share this hunt</button>
    <a class="btn ghost" href="#/verify/${id}">Verify this hunt</a>
    ${isHost ? '' : `<div style="margin-top:12px"><b>Host on another device?</b>
    <p class="lede">Restore your recovery file to get host controls back.</p>
    <input type="file" id="recovery-file" accept="application/json,.json">
    <div id="recovery-err"></div></div>`}
    ${spaceMode ? '' : `<a class="btn ghost" href="#/space/${id}">Space mode for a big screen</a>`}
  </div>`;
  if (state === 0) countdown($('#cd'), Number(f.close_ms), 'Closed');
  const action = $('#action');
  if (!spaceMode && state === 0 && chainNow() >= Number(f.close_ms)) {
    action.innerHTML = myGuess
      ? `<div class="ok">Guesses are closed. Your locked guess: <b>${esc(myGuess)}</b>. Waiting for the host to reveal by ${fmtTime(f.reveal_deadline_ms)}.</div>`
      : `<div class="card"><b>Guesses are closed.</b><p class="lede">This hunt closed ${fmtTime(f.close_ms)}. The host must reveal by ${fmtTime(f.reveal_deadline_ms)}, then anyone can draw the winners.</p><a class="btn secondary" href="#/create">Host your own</a></div>`;
  } else if (!spaceMode && state === 0 && chainNow() < Number(f.close_ms)) {
    action.innerHTML = myGuess
      ? `<div class="ok">Locked in: <b>${esc(myGuess)}</b>. Reveal after ${fmtTime(f.close_ms)}.</div>`
      : huntFull
      ? `<div class="card"><b>This hunt is full.</b>
          <p class="lede">All ${maxEntries} tracker slots are taken. No new guess can be locked, signed in or not.</p>
          <a class="btn secondary" href="#/create">Host your own</a></div>`
      : sampleReserved
      ? `<div class="card"><b>The sample hunt is nearly full.</b>
          <p class="lede">The last slots are reserved for signed-in trackers. Sign in with Google to lock a guess, or host your own hunt.</p>
          <div class="context-auth"><span id="auth-label"></span><div id="google-signin"></div></div>
          <a class="btn secondary" href="#/create">Host your own</a></div>`
      : `<form id="guess-form" class="card">
          <label for="f-guess">Your guess</label>
          <input id="f-guess" name="guess" required maxlength="200" autocomplete="off" enterkeyhint="go" placeholder="One guess. Make it count.">
          <div id="guess-err" aria-live="polite"></div>
          <button class="btn" type="submit">Lock in my guess</button>
          <small class="lede">No wallet, no gas. One guess per Google account. Sample hunt guesses need no sign-in. Answers use ASCII letters, digits and spaces; accents are dropped.</small>
          <div id="turnstile-box"></div>
          <div class="context-auth"><span id="auth-label"></span><div id="google-signin"></div></div>
        </form>`;
    const gf = $('#guess-form');
    if (gf) {
      const gi = gf.elements.guess;
      try { gi.value = sessionStorage.getItem('ct-guess-draft-' + id) || ''; } catch {}
      gi.addEventListener('input', () => { try { sessionStorage.setItem('ct-guess-draft-' + id, gi.value); } catch {} });
    }
    if (gf) gf.addEventListener('submit', async (e) => {
      e.preventDefault();
      const rawGuess = String(new FormData(e.target).get('guess') ?? '').trim();
      const guess = normalize(rawGuess);
      const btn = e.target.querySelector('button');
      btn.disabled = true; btn.textContent = 'Pressing your footprint into the snow…';
      try {
        if (!guess) throw new Error('Guess is empty after dropping non-ASCII and punctuation.');
        const guard = {};
        if (isSample && !Auth.payload().googleIdToken) {
          Object.assign(guard, await solveSampleGuard(id, btn));
        }
        await api('/api/guess', { huntId: id, guess, ...guard });
        sessionStorage.removeItem('ct-guess-draft-' + id);
        localStorage.setItem('ct-guess-' + id, guess + asciiWarning(rawGuess));
        e.target.classList.add('ripple');
        setTimeout(() => hunt(id), 600);
      } catch (err) {
        $('#guess-err').innerHTML = `<div class="err">${esc(err.message)}</div>`;
        btn.disabled = false; btn.textContent = 'Lock in my guess';
      }
    });
  }
  if (isSample) renderTurnstile($('#turnstile-box'));
  if ($('#google-signin')) { Auth.label().then((t)=>{const el=$('#auth-label'); if(el) el.textContent=t;}); Auth.renderSignIn($('#google-signin'), () => hunt(id)); }
  if (!spaceMode && isHost && state === 0) {
    action.insertAdjacentHTML('beforeend', `<div class="card"><h2 style="margin-top:0">Host controls</h2>
      <form id="clue-form"><label for="f-clue">Drop another clue</label>
        <textarea id="f-clue" name="clue" maxlength="500" rows="2" required></textarea>
        <button class="btn ghost" type="submit">Drop clue</button></form>
      <button class="btn" id="reveal" ${chainNow() < Number(f.close_ms) ? 'disabled' : ''}>
        Reveal the answer</button>
      <small class="lede">${chainNow() < Number(f.close_ms)
        ? 'Reveal unlocks when guesses close.' : 'Guesses are closed. Reveal when ready.'}</small>
      <div id="host-err"></div></div>`);
    $('#clue-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const cb = e.target.querySelector('button'); if (cb.disabled) return;
      cb.disabled = true; cb.textContent = 'Dropping clue…';
      try {
        await api('/api/clue', { huntId: id, clue: new FormData(e.target).get('clue').trim() });
        hunt(id);
      } catch (err) { $('#host-err').innerHTML = `<div class="err" role="alert">${esc(err.message)}</div>`;
        cb.disabled = false; cb.textContent = 'Drop clue'; }
    });
    $('#reveal').addEventListener('click', async (e) => {
      e.target.disabled = true; e.target.textContent = 'Breaking the seal…';
      try {
        await api('/api/reveal',
          { huntId: id, answer: hostRec.answer, salt: hostRec.salt });
        hunt(id);
      } catch (err) {
        if (await refreshIfLanded(id, 0)) return;
        $('#host-err').innerHTML = `<div class="err">${esc(err.message)}</div>`;
        e.target.disabled = false; e.target.textContent = 'Reveal the answer';
      }
    });
  }
  if (!spaceMode && state === 1) {
    action.insertAdjacentHTML('beforeend',
      `<button class="btn" id="draw">Draw the winners</button>
       <small class="lede">Anyone can draw. Sui native randomness decides, in the open.</small>
       <div id="draw-err"></div>`);
    $('#draw').addEventListener('click', async (e) => {
      e.target.disabled = true; e.target.textContent = 'Snow is drifting…';
      try {
        await api('/api/draw', { huntId: id });
        hunt(id);
      } catch (err) {
        if (await refreshIfLanded(id, 1)) return;
        $('#draw-err').innerHTML = `<div class="err">${esc(err.message)}</div>`;
        e.target.disabled = false; e.target.textContent = 'Draw the winners';
      }
    });
  }
  if (!spaceMode && state === 0 && chainNow() > Number(f.reveal_deadline_ms)) {
    action.insertAdjacentHTML('beforeend',
      `<button class="btn ghost" id="void">Void this hunt (reveal deadline passed)</button>`);
    $('#void').addEventListener('click', async (e) => {
      if (e.target.disabled) return; e.target.disabled = true; e.target.textContent = 'Voiding…';
      try { await api('/api/void', { huntId: id }); hunt(id); }
      catch (err) {
        if (await refreshIfLanded(id, 0)) return;
        e.target.disabled = false; e.target.textContent = 'Void this hunt (reveal deadline passed)';
        action.insertAdjacentHTML('beforeend', `<div class="err" role="alert">${esc(err.message)}</div>`);
      }
    });
  }
  const share = $('#share');
  if (share) share.addEventListener('click', async () => {
    if (share.disabled) return; share.disabled = true;
    try { await shareCard(f, winners, id); }
    catch { share.textContent = 'Share failed, try again'; }
    finally { share.disabled = false; }
  });
  const shareLink = $('#share-link');
  if (shareLink) shareLink.addEventListener('click', async () => {
    if (shareLink.disabled) return; shareLink.disabled = true;
    const url = location.origin + location.pathname + '#/hunt/' + id;
    const data = { title: 'COLD TRAIL hunt', text: String(f.title), url };
    try {
      if (navigator.share && (!navigator.canShare || navigator.canShare(data))) {
        await navigator.share(data);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        shareLink.textContent = 'Hunt link copied';
      } else { shareLink.textContent = url; }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        try { await navigator.clipboard.writeText(url); shareLink.textContent = 'Hunt link copied'; }
        catch { shareLink.textContent = url; }
      }
    } finally { shareLink.disabled = false; }
  });
  const rf = $('#recovery-file');
  if (rf) rf.addEventListener('change', (e) => restoreRecovery(e.target.files[0], $('#recovery-err')));
  if (spaceMode) setTimeout(() => {
    if (location.hash.startsWith('#/space/')) hunt(id, true);
  }, 15000);
}

async function shareCard(f, winners, huntId) {
  const c = document.createElement('canvas');
  c.width = 1200; c.height = 675;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, 675);
  g.addColorStop(0, '#10162b'); g.addColorStop(1, '#27335a');
  x.fillStyle = g; x.fillRect(0, 0, 1200, 675);
  x.fillStyle = '#ff8a3d';
  for (let i = 0; i < 5; i++) {
    x.beginPath();
    x.ellipse(120 + i * 70, 560 - i * 46, 17, 25, 0.3, 0, Math.PI * 2);
    x.fill();
  }
  x.fillStyle = '#eef3fb';
  x.font = '900 84px Fraunces, Georgia, serif';
  x.fillText('COLD TRAIL', 90, 170);
  x.fillStyle = '#7fd4e8'; x.font = '42px Instrument Sans, sans-serif';
  x.fillText('Follow the tracks. Prove it was fair.', 92, 240);
  x.fillStyle = '#eef3fb'; x.font = '700 52px Instrument Sans, sans-serif';
  const t = String(f.title); x.fillText(t.length > 34 ? t.slice(0, 33) + '…' : t, 92, 350);
  x.font = '36px Instrument Sans, sans-serif'; x.fillStyle = '#a9b6d3';
  x.fillText(winners.length + ' winner' + (winners.length === 1 ? '' : 's') +
    ' drawn by Sui randomness', 92, 420);
  x.fillText(location.host, 92, 600);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  if (!blob) throw new Error('share card failed');
  const file = new File([blob], 'cold-trail-share.png', { type: 'image/png' });
  const url = location.origin + location.pathname + '#/hunt/' + huntId;
  const data = { title: 'COLD TRAIL', text: 'Follow the tracks. Prove it was fair.', url, files: [file] };
  try {
    if (navigator.share && navigator.canShare && navigator.canShare(data)) {
      await navigator.share(data);
      return;
    }
  } catch (err) { if (err?.name === 'AbortError') return; /* fall through to download */ }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'cold-trail-share.png'; a.click();
  URL.revokeObjectURL(a.href);
}

// ---------------- verify ----------------
// Chain events only: commitment, clues, guesses, reveal (answer + salt),
// draw and void all come from Move events with their tx digests. Nothing
// is read from localStorage, so a judge on a fresh device sees the same
// proof as the host.
async function verify(id) {
  document.body.classList.remove('space');
  loading('Checking the trail…');
  let data;
  try { data = await api('/api/hunt?id=' + id); }
  catch (e) { errorState(e.message); return; }
  app.removeAttribute('aria-busy');
  const events = data.events ?? [];
  const created = events.find((e) => e.type === 'HuntCreated');
  const revealed = events.find((e) => e.type === 'Revealed');
  const drawn = events.find((e) => e.type === 'Drawn');
  const voided = events.find((e) => e.type === 'Voided');
  const guesses = events.filter((e) => e.type === 'GuessSubmitted');
  const clues = [];
  if (created) {
    (created.json.clues ?? []).forEach((c) => clues.push(c));
    events.filter((e) => e.type === 'ClueAdded')
      .forEach((e) => { clues[Number(e.json.index)] = e.json.clue; });
  }
  const commitment = created ? hex(bytesFrom(created.json.commitment)) : '';
  const answer = revealed ? revealed.json.answer : null;
  const salt = revealed ? bytesFrom(revealed.json.salt) : null;
  const correct = answer
    ? guesses.filter((g) => normalize(g.json.guess) === answer)
      .map((g) => g.json.player)
    : [];
  const winners = drawn ? (drawn.json.winners ?? []) : [];
  const txLink = (e, label) => e && e.digest
    ? `<a href="${explorer(e.digest)}" target="_blank" rel="noopener">${esc(label)}</a>` : '';
  app.innerHTML = `${brand(true)}
  <h1>Verify</h1>
  <p class="lede">Events are fetched through our worker, then the hash is recomputed in your browser. Use the explorer links for a fully independent check.</p>
  <div class="card"><b>Hunt object</b><p class="mono">${esc(id)}</p>
    <a href="${explorerObj(id)}" target="_blank" rel="noopener">Open in explorer</a>
    <p class="lede">Package <span class="mono">${esc(data.packageId)}</span></p>
    ${created ? `<p>${esc(created.json.title)}</p>
    <p class="lede">Close ${fmtTime(created.json.close_ms)} · reveal by
    ${fmtTime(created.json.reveal_deadline_ms)} · ${esc(created.json.winner_count)} winner(s)</p>
    ${txLink(created, 'Creation transaction')}` : '<p class="lede">Creation event not found.</p>'}
  </div>
  <div class="card"><b>Clues from events</b>
    ${clues.length ? clues.map((c, i) =>
      `<div class="clue"><small>Clue ${i + 1}</small><p>${esc(c)}</p></div>`).join('')
      : '<p class="lede">No clue events found.</p>'}
  </div>
  <div class="card"><b>Sealed commitment</b><p class="mono">${esc(commitment)}</p>
    <p class="lede">sha256("cold-trail:v3" || length || normalized_answer || salt),
    emitted at creation, before any guess. Normalisation is exactly:
    <span class="mono">ASCII lowercase, drop non letter/digit/space, collapse whitespace, trim</span>.
    The contract re-normalizes every guess at reveal and refuses an
    unnormalized revealed answer.</p>
    ${answer ? `<p>Revealed answer: <b>${esc(answer)}</b></p>
    <p class="lede">Salt from the Revealed event: <span class="mono">${esc(hex(salt))}</span></p>
    <button class="btn ghost" id="recheck">Recompute the hash in my browser</button>
    <div id="recheck-out"></div><p>${txLink(revealed, 'Reveal transaction')}</p>`
    : '<p class="lede">Not revealed yet.</p>'}
    ${voided ? `<p class="err">Voided: host missed the reveal deadline.</p>
    <p>${txLink(voided, 'Void transaction')}</p>` : ''}
  </div>
  <div class="card"><b>Entries (${guesses.length}) from GuessSubmitted events</b>
    ${guesses.length
      ? guesses.map((g) => `<div class="winner"><span class="fp"></span>
          <span><b>${esc(g.json.guess)}</b><br><span class="mono">${esc(short(g.json.player))}</span>
          ${g.digest ? `<br><a href="${explorer(g.digest)}" target="_blank" rel="noopener">guess tx</a>` : ''}</span></div>`).join('')
      : '<p class="lede">No guesses yet.</p>'}
  </div>
  <div class="card"><b>Correct (${correct.length}) · Winners (${winners.length})</b>
    ${correct.length ? `<p class="lede">Correct solvers, recomputed here from guess events:</p>
    ${correct.map((w) => `<p class="mono">${esc(w)}</p>`).join('')}` : ''}
    ${winners.length ? `<p class="lede">Winners from the Drawn event:</p>
    ${winners.map((w) => `<p class="mono">${esc(w)}</p>`).join('')}
    <p>${txLink(drawn, 'Draw transaction')}</p>`
      : '<p class="lede">Draw has not happened yet.</p>'}
  </div>
  <a class="btn ghost" href="#/hunt/${id}">Back to the hunt</a>`;
  const btn = $('#recheck');
  if (btn) btn.addEventListener('click', async () => {
    if (btn.disabled) return; btn.disabled = true;
    const pre = commitmentPreimage(answer, salt);
    const digest = hex(await sha256(pre));
    $('#recheck-out').innerHTML = digest === commitment
      ? '<div class="ok">Match. The revealed answer is the sealed answer.</div>'
      : '<div class="err">Mismatch. This should be impossible; the contract would have refused the reveal.</div>';
  });
}

// ---------------- router ----------------

// ---------------- your trail (behind Google sign-in) ----------------
async function trail() {
  document.body.classList.remove('space');
  footprints(2);
  const scanIds = (prefix) => { const out = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(prefix)) out.push(k.slice(prefix.length)); } } catch {} return out.filter((x) => /^0x[0-9a-fA-F]{64}$/.test(x)); };
  const joinedIds = scanIds('ct-guess-');
  const hostedIds = scanIds('ct-host-');
  const myHunts = [...hostedIds.map((id) => ({ id, role: 'Hosting' })),
    ...joinedIds.filter((id) => !hostedIds.includes(id)).map((id) => ({ id, role: 'Tracking' }))].slice(0, 8);
  const hasDraft = (() => { try { return !!sessionStorage.getItem('ct-create-draft'); } catch { return false; } })();
  if (!Auth.signedIn()) {
    app.innerHTML = `${brand(true)}
    <section class="passport gate">
      <p class="kicker">Your trail</p>
      <h1>Sign in to see your hunts</h1>
      <p class="lede">Your hunts, guesses and badges sit behind your Google account, not on the home screen. Sign in once and this page becomes yours. The sample hunt stays open without sign-in.</p>
      <div class="context-auth"><div id="google-signin"></div></div>
      <p class="fineprint">Google Sign-In, not zkLogin. Your sponsored Sui account is derived from your verified Google identity. No wallet, no gas.</p>
    </section>`;
    Auth.renderSignIn($('#google-signin'), () => trail());
    return;
  }
  loading('Opening your trail…');
  let me = null, meError = null;
  try { me = await Auth.profile(); } catch (e) { meError = e.message; }
  app.removeAttribute('aria-busy');
  if (!me || !me.profile) {
    Auth.signOut();
    app.innerHTML = `${brand(true)}
    <div class="err">Your sign-in could not be verified${meError ? ': ' + esc(meError) : ''}. Sign in again.</div>
    <div class="actions"><a class="btn primary" href="#/trail">Try again</a><a class="btn secondary" href="#/">Back home</a></div>`;
    return;
  }
  const prof = me.profile;
  const first = prof.givenName || (prof.name || 'Tracker').split(' ')[0];
  const badges = [['Signed in', true], ['Tracker', joinedIds.length > 0],
    ['Trail host', hostedIds.length > 0], ['Both sides', joinedIds.length > 0 && hostedIds.length > 0]];
  app.innerHTML = `${brand(true)}
  <section class="passport">
    <div class="passport-head">
      ${prof.picture ? `<img class="passport-photo" src="${esc(prof.picture)}" alt="" referrerpolicy="no-referrer">`
        : `<span class="passport-avatar" aria-hidden="true">${esc(first.charAt(0).toUpperCase())}</span>`}
      <div><p class="kicker">Your trail</p><h2>Welcome back, ${esc(first)}</h2></div>
      <span class="passport-count">${joinedIds.length + hostedIds.length} hunt${joinedIds.length + hostedIds.length === 1 ? '' : 's'}</span>
    </div>
    <p class="passport-sub">Signed in with Google. Sponsored account <span class="mono">${esc(me.address.slice(0, 10))}…${esc(me.address.slice(-6))}</span>, no wallet, no gas. Hunts you joined or hosted on this device are listed below.</p>
    <div class="passport-stats">
      <div><b>${joinedIds.length}</b><span>tracking</span></div>
      <div><b>${hostedIds.length}</b><span>hosting</span></div>
      <div><b>${badges.filter((b) => b[1]).length}/4</b><span>badges</span></div>
    </div>
    <ul class="badges">${badges.map(([label, got]) => `<li class="${got ? 'got' : ''}"><span aria-hidden="true">${got ? '●' : '○'}</span>${label}</li>`).join('')}</ul>
    ${hasDraft ? `<a class="resume-draft" href="#/create">You have a hunt draft waiting. Continue it <span aria-hidden="true">→</span></a>` : ''}
    ${myHunts.length ? `<div class="my-hunts"><p class="sim-label">Pick up your hunts</p>
      ${myHunts.map((h) => `<a class="my-hunt" href="#/hunt/${esc(h.id)}" data-my-hunt="${esc(h.id)}">
        <span class="my-hunt-role">${h.role}</span>
        <span class="my-hunt-title" data-my-title>Loading hunt…</span>
        <span class="my-hunt-state" data-my-state></span>
        <span aria-hidden="true">→</span></a>`).join('')}
    </div>` : `<p class="passport-empty">Nothing on your trail yet. Join the sample or host your first hunt, and it will appear here.</p>`}
    <div class="actions">
      <a class="btn primary" href="#/create">Host a hunt</a>
      <button class="btn secondary" type="button" data-sign-out>Sign out</button>
    </div>
  </section>`;
  const so = $('[data-sign-out]');
  if (so) so.addEventListener('click', () => { Auth.signOut(); trail(); });
  document.querySelectorAll('[data-my-hunt]').forEach(async (el) => {
    try {
      const h = await api('/api/hunt?id=' + el.dataset.myHunt);
      const t = el.querySelector('[data-my-title]'); const st = el.querySelector('[data-my-state]');
      if (t) t.textContent = h.fields?.title || 'Untitled hunt';
      if (st) st.textContent = ['Live', 'Revealed', 'Drawn', 'Voided'][Number(h.fields?.state ?? 0)] || '';
    } catch { const t = el.querySelector('[data-my-title]'); if (t) t.textContent = 'Hunt ' + el.dataset.myHunt.slice(0, 10) + '…'; }
  });
}

function route() {
  clearInterval(timer);
  const hash = location.hash || '#/';
  const huntMatch = hash.match(/^#\/hunt\/(0x[0-9a-fA-F]{64})$/);
  const spaceMatch = hash.match(/^#\/space\/(0x[0-9a-fA-F]{64})$/);
  const verifyMatch = hash.match(/^#\/verify\/(0x[0-9a-fA-F]{64})$/);
  if (huntMatch) return hunt(huntMatch[1]);
  if (spaceMatch) return hunt(spaceMatch[1], true);
  if (verifyMatch) return verify(verifyMatch[1]);
  if (hash === '#/create') return create();
  if (hash === '#/trail') return trail();
  return home();
}
document.addEventListener('click',(e)=>{
 const back=e.target.closest('[data-back]'); if(back){goBack();return;}
 const a=e.target.closest('a[href^="#/"]'); if(a){e.preventDefault();navigate(a.getAttribute('href'));}
});
window.addEventListener('offline', () => {
  if (!$('#ct-offline')) app.insertAdjacentHTML('afterbegin',
    '<div class="err" id="ct-offline" role="alert">You are offline. Pages already loaded still read fine; guesses and hosting need a connection.</div>');
});
window.addEventListener('online', () => { const b = $('#ct-offline'); if (b) b.remove(); });
window.addEventListener('popstate',(e)=>{navDepth=Math.max(0,e.state?.ct||0);route();});
window.addEventListener('hashchange',()=>{if(!history.state?.ct)route();});
if(!history.state?.ct)history.replaceState({ct:0},'',location.hash||'#/');
route();
