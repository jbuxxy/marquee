function getCookie(name) {
  const match = document.cookie.match(new RegExp('(?:^|; )(?:__Host-)?' + name + '=([^;]*)'));
  return match ? decodeURIComponent(match[1]) : null;
}

async function apiPost(path, body) {
  const csrfToken = getCookie('marquee_csrf');
  const res = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
    },
    body: JSON.stringify(body || {}),
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `request failed (${res.status})`);
  notifyChanged();
  return data;
}

async function apiGet(path) {
  const res = await fetch(path, { credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `request failed (${res.status})`);
  return data;
}

async function apiDelete(path) {
  const csrfToken = getCookie('marquee_csrf');
  const res = await fetch(path, {
    method: 'DELETE',
    headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {},
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `request failed (${res.status})`);
  notifyChanged();
  return data;
}

// Inside the dashboard's Settings panel (/admin?embed=1): tell the dashboard something
// was saved, so it reloads to show it when the panel closes.
function notifyChanged() {
  if (window.parent !== window) {
    try { window.parent.postMessage({ mqAdmin: 'changed' }, location.origin); } catch { /* not embedded by us */ }
  }
}

// Escape inside the dashboard's Settings panel closes it (the dashboard can't see keys
// pressed in here). Left alone while a dialog of the page itself is open.
if (window.parent !== window) {
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (document.querySelector('.import-box:not([hidden]), .logo-search:not([hidden])')) return;
    try { window.parent.postMessage({ mqAdmin: 'close' }, location.origin); } catch { /* not embedded by us */ }
  });
}
