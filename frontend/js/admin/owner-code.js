// Admin → Security: set up the owner's authenticator-code sign-in (server/routes/ownerAuth.js).
// The QR code is drawn locally from a pinned, integrity-checked copy of qrcode-generator, so
// the secret never leaves this page.
(function () {
  const el = document.getElementById('owner-code-section');
  if (!el) return;
  const QR_LIB = ['https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js', 'sha384-8FWZA6BGMXhsfO+BLtrJK0We6gg5o1JyO8xQm6peWDEUs17ACA5ziE/NIAkl9z2k'];
  let qrLoad = null;
  function loadQr() {
    if (!qrLoad) qrLoad = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = QR_LIB[0]; s.integrity = QR_LIB[1]; s.crossOrigin = 'anonymous';
      s.onload = resolve; s.onerror = () => { qrLoad = null; reject(new Error('QR library failed to load')); };
      document.head.appendChild(s);
    });
    return qrLoad;
  }

  async function render() {
    let status;
    try { status = await apiGet('/admin/api/owner-code'); } catch { el.innerHTML = ''; return; }
    if (status.envManaged) {
      el.innerHTML = '<p class="status-text">On — set by the <code>OWNER_TOTP_SECRET</code> environment variable.</p>';
      return;
    }
    if (status.enabled) {
      el.innerHTML = `
        <p class="status-text">On. On the dashboard, tap the crown in the bottom bar three times quickly, then enter the 6-digit code from your authenticator app. It signs you in as <strong>${escapeHtml(status.name)}</strong> (the owner view) and into this admin page.</p>
        <button type="button" class="secondary" id="owner-code-disable">Turn off</button>
        <p id="owner-code-msg" class="error-text"></p>`;
      el.querySelector('#owner-code-disable').addEventListener('click', async () => {
        if (!confirm('Turn off authenticator sign-in? Owner sessions started with a code will end within a day.')) return;
        try { await apiPost('/admin/api/owner-code/disable'); render(); }
        catch (err) { el.querySelector('#owner-code-msg').textContent = err.message; }
      });
      return;
    }
    el.innerHTML = `
      <p class="status-text">Sign in on the dashboard as the owner with a code from an authenticator app (Google Authenticator, 1Password, Authy…), reached through a hidden crown in the bottom bar. The admin password keeps working too.</p>
      <button type="button" id="owner-code-start">Set up</button>`;
    el.querySelector('#owner-code-start').addEventListener('click', startSetup);
  }

  async function startSetup() {
    let setup;
    try { setup = await apiPost('/admin/api/owner-code/setup'); }
    catch (err) { el.innerHTML = `<p class="error-text">${escapeHtml(err.message)}</p>`; return; }
    el.innerHTML = `
      <p class="status-text">1. Scan this with your authenticator app (or enter the key by hand).</p>
      <div id="owner-code-qr" style="background:#fff;display:inline-block;padding:12px;border-radius:8px"></div>
      <p class="status-text">Key: <code style="user-select:all">${escapeHtml(setup.secret.replace(/(.{4})/g, '$1 ').trim())}</code></p>
      <label>2. Name shown when you're signed in <input type="text" id="owner-code-name" maxlength="40" placeholder="Owner"></label>
      <label>3. Enter the 6-digit code it shows <input type="text" id="owner-code-code" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label>
      <button type="button" id="owner-code-confirm">Turn on</button>
      <button type="button" class="secondary" id="owner-code-cancel">Cancel</button>
      <p id="owner-code-msg" class="error-text"></p>`;
    try {
      await loadQr();
      const qr = qrcode(0, 'M');
      qr.addData(setup.uri);
      qr.make();
      el.querySelector('#owner-code-qr').innerHTML = qr.createSvgTag({ cellSize: 5, margin: 0, scalable: false });
    } catch {
      el.querySelector('#owner-code-qr').textContent = 'QR code unavailable — enter the key by hand.';
    }
    el.querySelector('#owner-code-cancel').addEventListener('click', render);
    el.querySelector('#owner-code-confirm').addEventListener('click', async () => {
      const msg = el.querySelector('#owner-code-msg');
      msg.textContent = '';
      try {
        await apiPost('/admin/api/owner-code/confirm', {
          code: el.querySelector('#owner-code-code').value.replace(/\D/g, ''),
          name: el.querySelector('#owner-code-name').value,
        });
        render();
      } catch (err) { msg.textContent = err.message; }
    });
  }

  // Loaded when the Security tab is opened (after sign-in), not on page load.
  document.querySelector('[data-tab="security"]')?.addEventListener('click', render);
})();
