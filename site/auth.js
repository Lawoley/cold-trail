// Single auth interface.
// - If the worker reports a Google OAuth client ID, Google Sign-In
//   (Google Identity Services) is offered. The ID token goes to the
//   worker, which verifies it and derives the sponsored account from
//   the verified Google `sub`. This is NOT zkLogin and is not labelled
//   as such anywhere.
// - Writes require Google sign-in. The only exception is guessing on
//   the labelled sample hunt, which uses a per-device account so judges
//   can play without signing in.
(function () {
  function deviceId() {
    let id = localStorage.getItem('ct-device');
    if (!id) {
      id = 'dev-' + crypto.randomUUID();
      localStorage.setItem('ct-device', id);
    }
    return id;
  }
  let configPromise = null;
  function config() {
    if (!configPromise) {
      configPromise = fetch('/api/config').then((r) => {
          if (!r.ok) throw new Error('config ' + r.status); return r.json();
        })
        .catch(() => { configPromise = null;
          return { googleClientId: null, auth: 'config-unavailable' }; });
    }
    return configPromise;
  }
  function googleToken() {
    return sessionStorage.getItem('ct-google-id-token') || null;
  }
  function inAppBrowser() {
    const ua = navigator.userAgent || '';
    return /Telegram|TelegramBot|TDesktop|Twitter|FBAN|FBAV|Instagram|Line\/|MicroMessenger|Snapchat|TikTok|wv\)|WebView/i.test(ua) ||
      (typeof window !== 'undefined' && !!window.TelegramWebviewProxy);
  }
  let gisPromise = null;
  function loadGis() {
    if (!gisPromise) {
      gisPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://accounts.google.com/gsi/client';
        s.async = true;
        s.onload = resolve;
        s.onerror = () => { gisPromise = null; reject(new Error('gis load failed')); };
        document.head.appendChild(s);
      });
    }
    return gisPromise;
  }
  const Auth = {
    deviceId,
    config,
    inAppBrowser,
    async kind() {
      const c = await config();
      if (c.googleClientId && googleToken()) return 'google-sign-in';
      if (c.googleClientId) return 'google-sign-in-ready';
      return c.auth === 'config-unavailable' ? 'config-unavailable' : 'google-sign-in-required';
    },
    async label() {
      const k = await this.kind();
      if (k === 'google-sign-in') {
        return 'Signed in with Google. Sponsored account, no wallet, no gas. Not zkLogin.';
      }
      if (k === 'google-sign-in-ready') {
        return 'Sign in with Google to host or lock a guess. The sample hunt is open without sign-in.';
      }
      if (k === 'config-unavailable') return 'Sign-in could not load. Check your connection and retry. The sample hunt still works without sign-in.';
      return 'Google sign-in is required. Not zkLogin.';
    },
    payload() {
      const token = googleToken();
      return token ? { deviceId: deviceId(), googleIdToken: token }
        : { deviceId: deviceId() };
    },
    signedIn() { return !!googleToken(); },
    signOut() { sessionStorage.removeItem('ct-google-id-token'); },
    async profile() {
      const r = await fetch('/api/me', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(this.payload()),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'sign-in failed');
      return j;
    },
    async address() {
      const r = await fetch('/api/me', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(this.payload()),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'sign-in failed');
      return j.address;
    },
    // Render the Google button into el if configured. Calls onDone after
    // a token is stored. In an in-app browser Google may block sign-in,
    // so show the open-in-browser escape instead of a dead button.
    async renderSignIn(el, onDone) {
      if (!el) return;
      const c = await config();
      if (!c.googleClientId) {
        el.innerHTML = '<p class="lede">Google Sign-In could not load. ' +
          'Check your connection, then retry. The sample hunt still works without sign-in.</p>' +
          '<button class="btn ghost" type="button" id="ct-auth-retry">Retry sign-in</button>';
        const rb = el.querySelector('#ct-auth-retry');
        if (rb) rb.addEventListener('click', () => { rb.disabled = true; Auth.renderSignIn(el, onDone); }, { once: true });
        return;
      }
      if (inAppBrowser()) {
        el.innerHTML = '<p class="lede">You are in an in-app browser, where ' +
          'Google sign-in is often blocked. Open this page in Safari or ' +
          'Chrome to sign in with Google. The sample hunt still works here.</p>' +
          '<button class="btn ghost" type="button" id="ct-copy-link">Copy hunt link</button>';
        const btn = el.querySelector('#ct-copy-link');
        if (btn) btn.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(location.href); btn.textContent = 'Link copied'; }
          catch { btn.textContent = location.href; btn.style.whiteSpace = 'normal'; btn.style.wordBreak = 'break-all'; }
        });
        return;
      }
      try {
        await loadGis();
        window.google.accounts.id.initialize({
          client_id: c.googleClientId,
          callback: (resp) => {
            if (resp && resp.credential) {
              sessionStorage.setItem('ct-google-id-token', resp.credential);
              if (onDone) onDone();
            } else {
              el.innerHTML = '<p class="lede">Google sign-in did not finish. Try again, or open this page in Safari or Chrome.</p>';
            }
          },
        });
        window.google.accounts.id.renderButton(el,
          { theme: 'outline', size: 'large', text: 'signin_with' });
      } catch {
        el.innerHTML = '<p class="lede">Google Sign-In could not load. ' +
          'Open this page in Safari or Chrome and retry. The sample hunt still works without sign-in.</p>' +
          '<button class="btn ghost" type="button" id="ct-auth-retry">Retry sign-in</button>';
        const rb = el.querySelector('#ct-auth-retry');
        if (rb) rb.addEventListener('click', () => { rb.disabled = true; Auth.renderSignIn(el, onDone); }, { once: true });
      }
    },
  };
  window.Auth = Auth;
})();
