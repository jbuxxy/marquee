const YAML = require('yaml');

// IMPORT FROM OTHER DASHBOARDS — turns another dashboard's config into proposed apps the
// admin picks from (Apps → Import…). Nothing is saved here: preview() only reads, and the
// route saves what was ticked through the normal apps rules (server/lib/apps.js).
//
//   homepage   Homepage's services.yaml (groups → services: href, icon, description,
//              widget { type, url, key… }) or bookmarks.yaml
//   dashy      Dashy's conf.yml (sections → items: title, url, icon, description)
//   homarr     a Homarr export (apps: name, url/href, appearance.iconUrl/iconUrl)
//   apps       a Marquee apps list (Export apps, or an older install's): [ { label, url, logo, placement, kind… } ]
//
// Widgets tell us what an app is (Tautulli, Emby, Navidrome…), so it lands as a known
// kind with its connection, ready to show live activity or stats. Secrets written as
// templates ({{HOMEPAGE_VAR_…}}, ${…}) are never imported: the app is flagged "add key".

const MAX_BYTES = 1024 * 1024;
const MAX_APPS = 200;
const FORMATS = ['homepage', 'dashy', 'homarr', 'apps'];

// What a widget/app type (or a name) means here: a built-in service or a known kind.
const TYPE_MAP = {
  overseerr: { service: 'seerr' }, jellyseerr: { service: 'seerr' }, seerr: { service: 'seerr' },
  plex: { service: 'plex' }, jellyfin: { service: 'jellyfin' },
  audiobookshelf: { service: 'abs' }, abs: { service: 'abs' },
  tautulli: { service: 'tautulli' }, jellystat: { service: 'jellystat' },
  llibro: { service: 'llibro' }, readmeabook: { service: 'llibro' }, rmab: { service: 'llibro' },
  emby: { kind: 'emby' },
  navidrome: { kind: 'subsonic' }, subsonic: { kind: 'subsonic' }, gonic: { kind: 'subsonic' }, airsonic: { kind: 'subsonic' }, ampache: { kind: 'subsonic' },
  mealie: { kind: 'mealie' }, djllama: { kind: 'djllama' }, llamaamp: { kind: 'llamaamp' },
};
const ROLE_PLACEMENT = { requester: 'card', player: 'watch', stats: 'none', link: 'bookmark' };

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');
const isTemplate = (v) => typeof v === 'string' && /\{\{.*\}\}|\$\{.*\}/.test(v);
const httpUrl = (v) => (typeof v === 'string' && /^https?:\/\/[^\s"'<>]+$/i.test(v.trim()) && !isTemplate(v) ? v.trim() : '');
const slug = (v) => String(v || '').toLowerCase().replace(/\.(png|svg|webp|jpe?g)$/, '').replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80);

// An icon reference from any of these dashboards → a Marquee logo.
function mapIcon(icon) {
  const v = str(icon, 300);
  if (!v || isTemplate(v)) return '';
  let m;
  if ((m = /^si[-:]([a-z0-9-]+?)(?:-#[0-9a-f]{3,8})?$/i.exec(v))) return `si:${slug(m[1])}`;
  if ((m = /^mdi[-:]([a-z0-9-]+?)(?:-#[0-9a-f]{3,8})?$/i.exec(v))) return `mdi:${slug(m[1])}`;
  if ((m = /^(?:hl|sh|di)[-:]([a-z0-9-]+)$/i.exec(v))) return `di:${slug(m[1])}`;
  if (/^favicon$/i.test(v)) return 'site';
  if (/^https?:\/\//i.test(v)) {
    // dashboard-icons on a CDN → its name; anything else: the app's own icon.
    m = /dashboard-icons[^/]*\/(?:png|svg|webp)\/([a-z0-9-]+)\.(?:png|svg|webp)/i.exec(v);
    return m ? `di:${slug(m[1])}` : 'site';
  }
  if (/^[a-z0-9][a-z0-9-]*\.(png|svg|webp)$/i.test(v)) return `di:${slug(v)}`;
  return '';
}

function kindFor(type, ...names) {
  const t = slug(type);
  if (TYPE_MAP[t]) return TYPE_MAP[t];
  for (const n of names) {
    const s = slug(n).replace(/-(png|svg)$/, '');
    for (const key of Object.keys(TYPE_MAP)) if (s === key || s.split('-').includes(key)) return TYPE_MAP[key];
  }
  return {};
}

// One proposed app from whatever a dashboard had. `widget` carries connection hints.
function proposal({ label, url, icon, description, group, type, widget }, apps) {
  const name = str(label, 60);
  const href = httpUrl(url);
  if (!name || !href) return null;
  const { service, kind } = kindFor(type || widget?.type, name, icon);
  const role = apps.roleOf({ service, kind });
  const p = {
    label: name,
    description: str(description, 80),
    url: href,
    logo: mapIcon(icon) || (kind && apps.KNOWN[kind]?.logo) || '',
    placement: service ? apps.BUILTINS[service].placement : kind ? apps.KNOWN[kind].placement : ROLE_PLACEMENT[role],
    role,
    group: str(group, 60),
    ...(service ? { service } : {}),
    ...(kind ? { kind } : {}),
  };
  // A connection from the widget: address (the widget's, else the app's), key, user.
  if (service || apps.KNOWN[kind]?.connection) {
    const w = widget || {};
    const rawKey = w.key ?? w.apikey ?? w.apiKey ?? w.token ?? w.password;
    const conn = { url: httpUrl(w.url) || href };
    const user = w.username ?? w.user;
    if (typeof user === 'string' && !isTemplate(user)) conn.user = str(user, 100);
    if (typeof rawKey === 'string' && rawKey && !isTemplate(rawKey)) conn.key = str(rawKey, 500);
    // Navidrome's Homepage widget stores a token+salt, not the password Subsonic auth needs.
    if (kind === 'subsonic' && w.token && !w.password) delete conn.key;
    p.connection = conn;
    if (!conn.key) p.needs = 'key';
  }
  return p;
}

// ── Parsers ──────────────────────────────────────────────────────────────
function parseYaml(text) {
  return YAML.parse(text, { maxAliasCount: 100, uniqueKeys: false, prettyErrors: true });
}

// Homepage: a list of { Group: [ { Name: {…} } | { Subgroup: [ … ] } ] }. bookmarks.yaml
// has { Name: [ { href, icon, abbr } ] } entries instead.
function fromHomepage(doc, apps) {
  const out = [];
  const walk = (list, group) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      for (const [name, v] of Object.entries(entry)) {
        if (Array.isArray(v)) {
          // bookmark: a list of one object with href; otherwise a nested group
          if (v.length && v.every((x) => x && typeof x === 'object' && 'href' in x)) {
            const b = v[0];
            const p = proposal({ label: name, url: b.href, icon: b.icon, description: b.description, group }, apps);
            if (p) out.push({ ...p, placement: 'bookmark' });
          } else walk(v, name);
        } else if (v && typeof v === 'object') {
          const p = proposal({ label: name, url: v.href, icon: v.icon, description: v.description, group, widget: v.widget }, apps);
          if (p) out.push(p);
        }
      }
    }
  };
  walk(doc, '');
  return out;
}

function fromDashy(doc, apps) {
  const out = [];
  for (const section of Array.isArray(doc?.sections) ? doc.sections : []) {
    const items = Array.isArray(section?.items) ? section.items : [];
    for (const it of items) {
      const p = proposal({ label: it?.title, url: it?.url, icon: it?.icon, description: it?.description, group: section?.name }, apps);
      if (p) out.push(p);
    }
  }
  return out;
}

function fromHomarr(doc, apps) {
  const list = Array.isArray(doc?.apps) ? doc.apps : Array.isArray(doc) ? doc : [];
  return list.map((a) => proposal({
    label: a?.name,
    url: a?.behaviour?.externalUrl || a?.href || a?.url,
    icon: a?.appearance?.iconUrl || a?.iconUrl,
    description: a?.description,
    type: a?.integration?.type || a?.integrations?.[0]?.kind,
  }, apps)).filter(Boolean);
}

// Marquee apps (an export, or the editor's own list). Older installs kept AudioBookShelf,
// Llibro, Tautulli and Jellystat as apps (kinds); here they become those built-ins.
function fromApps(doc, apps) {
  const list = Array.isArray(doc?.apps) ? doc.apps : Array.isArray(doc?.links) ? doc.links : Array.isArray(doc) ? doc : [];
  const out = [];
  for (const a of list) {
    if (!a || typeof a !== 'object') continue;
    const type = a.service || a.kind || '';
    const mapped = kindFor(type);
    const service = mapped.service || null;
    const kind = mapped.kind || null;
    const label = str(a.label || a.name, 60);
    const url = httpUrl(a.url) || '';
    if (!label || (!url && !service)) continue;
    // A logo file from the other install's own assets can't come along: use the site's icon.
    const logo = /^(di|si):[a-z0-9][a-z0-9-]{0,80}$|^mdi:[a-z0-9-]{1,60}$|^site$/.test(a.logo || '') ? a.logo
      : /^img:/.test(a.logo || '') ? 'site' : mapIcon(a.logo || a.icon);
    const role = apps.roleOf({ service, kind, role: a.role });
    const p = {
      label, description: str(a.description, 80), url, logo,
      color: /^#[0-9a-f]{6}$/i.test(a.color || '') ? a.color.toLowerCase() : '',
      placement: ['card', 'watch', 'bookmark', 'none'].includes(a.placement) ? a.placement : ROLE_PLACEMENT[role],
      role,
      ...(service ? { service } : {}),
      ...(kind ? { kind } : {}),
      ...(a.hidden === true ? { hidden: true } : {}),
      ...(a.openWith && typeof a.openWith === 'object' ? { openWith: a.openWith } : {}),
    };
    if ((service || apps.KNOWN[kind]?.connection) && a.connection && typeof a.connection === 'object') {
      const conn = { url: httpUrl(a.connection.url) || url };
      if (typeof a.connection.key === 'string' && a.connection.key) conn.key = str(a.connection.key, 500);
      if (typeof a.connection.user === 'string' && a.connection.user) conn.user = str(a.connection.user, 100);
      p.connection = conn;
      if (!conn.key) p.needs = 'key';
    }
    out.push(p);
  }
  return out;
}

// Which format a pasted text is, when the admin didn't say.
function detect(doc) {
  if (Array.isArray(doc?.sections)) return 'dashy';
  if (doc && !Array.isArray(doc) && (Array.isArray(doc.apps) || Array.isArray(doc.links))) {
    const first = (doc.apps || doc.links)[0] || {};
    return 'label' in first || 'placement' in first ? 'apps' : 'homarr';
  }
  if (Array.isArray(doc)) {
    const first = doc[0] || {};
    if ('label' in first || 'placement' in first) return 'apps';
    if ('name' in first && ('href' in first || 'url' in first || 'appearance' in first)) return 'homarr';
    return 'homepage';
  }
  return null;
}

// → { format, apps: [proposal + { duplicate? }] } or throws with a message for the admin.
function preview(text, format, apps) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('paste a config or choose a file');
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('that file is over 1 MB');
  let doc;
  try { doc = parseYaml(text); } catch (err) { throw new Error(`couldn't read it: ${String(err.message).split('\n')[0]}`); }
  const fmt = FORMATS.includes(format) ? format : detect(doc);
  if (!fmt) throw new Error("couldn't tell which dashboard this is from; pick one");
  const list = { homepage: fromHomepage, dashy: fromDashy, homarr: fromHomarr, apps: fromApps }[fmt](doc, apps).slice(0, MAX_APPS);
  if (!list.length) throw new Error(`no apps with an http(s) address found in that ${fmt} config`);
  const existing = apps.getApps();
  const norm = (u) => String(u || '').toLowerCase().replace(/\/+$/, '');
  const seen = new Set();
  const { configStore } = require('../config');
  for (const p of list) {
    const key = p.service || norm(p.url);
    const sameService = p.service && existing.find((a) => a.service === p.service);
    const sameUrl = !sameService && p.url && existing.find((a) => norm(a.url) === norm(p.url));
    if (seen.has(key)) p.duplicate = 'listed twice';
    else if (sameService) {
      // The built-in is there; what may be missing is its connection.
      if (configStore.isServiceConfigured(p.service)) p.duplicate = 'already set up';
      else if (p.connection?.key) p.connects = sameService.id;
      else p.duplicate = 'already there; add its key in Apps';
    } else if (sameUrl) {
      // A plain link at the same address becomes the known app (keeping its card).
      if (p.kind && !sameUrl.service && !sameUrl.kind) p.upgrades = sameUrl.id;
      else p.duplicate = `same address as "${sameUrl.label}"`;
    }
    seen.add(key);
  }
  return { format: fmt, apps: list };
}

module.exports = { preview, mapIcon, kindFor, detect, FORMATS };
