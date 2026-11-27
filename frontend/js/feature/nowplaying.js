// ════════════════════════════════════════════════════════════════════
// NOW PLAYING — state, drag, ticker, anonymous mode
// ════════════════════════════════════════════════════════════════════

let nowPlayingDismissed = false;
let npTickerTimer    = null;
let npUpdateDebounce = null;
let npEntries        = [];
let npCurrentIdx     = 0;
let npHovered        = false;
// Identity of whatever's currently shown/tracked, keyed by streamKey() (see below) rather
// than raw array position — array order can shift between updates as streams come and go,
// but the key stays stable across a track change within the same session, which is what
// lets updateNowPlayingBar tell "same session, content changed" apart from "the set of
// active sessions changed" (see _doUpdateNowPlayingBar).
let npCurrentKey        = null; // streamKey() of whatever the compact bar is showing
let npKeyOrder          = [];   // streamKey()s from the last render, in order
let npCurrentContentSig = "";   // content-only sig of the shown entry — gates in-place updates
let npExpanded       = false;
let activeDetailStream = null;
let npDetailTickInterval = null;
let npBarProgressTick = null;
// Set by reviveNowPlaying() right before the (debounced) update that actually adds
// "visible" back — tells that later moment to play the grow-out-of-the-toolbar
// animation instead of just showing normally. npReviveSourceRect is the revive
// button's rect captured at click time, since by the time the debounced update
// runs the button is already hidden again and can't be re-measured.
let npPendingReviveAnimation = false;
let npReviveSourceRect = null;
// The CURRENTLY in-flight cleanup (transitionend listener + fallback timer) from
// whichever of npAnimateBarToRevive/npAnimateBarFromRevive is running, if any — a
// quick dismiss+revive (or revive+dismiss) back-to-back interrupts the first
// animation before its own cleanup ever gets to run naturally. Left untracked, that
// abandoned listener+timer fires LATER, after the second animation has already taken
// over the same inline styles, and stomps on it — silently overwriting the second
// animation's careful setup, which is what caused it to intermittently not visibly
// animate at all.
let npBarAnimCleanup = null;
// Each service (plex/jellyfin/abs) reports its status independently and
// asynchronously via setStreams() — on a fresh load there's a window before
// they've all checked in where allStreams looks completely empty even though a
// stream is genuinely still playing. _doUpdateNowPlayingBar's "nothing playing,
// clear the dismissed flag" branch used to fire during that window too, which
// silently un-dismissed the bar on the very next status update after every
// reload — the exact opposite of "stays closed until you reopen it." Suppressing
// that branch for the first few seconds after load gives every service time to
// report in at least once before we trust an empty allStreams as real.
const npLoadTime = Date.now();
const NP_STARTUP_GRACE_MS = 8000;

const allStreams = { plex: [], jellyfin: [], abs: [] };

const svcMeta = {
  plex:     { name: "Plex",     color: "var(--brand-plex)",     rgb: "229,160,13" },
  jellyfin: { name: "Jellyfin", color: "var(--brand-jellyfin)", rgb: "41,171,226" },
  abs:      { name: "ABS",      color: "var(--brand-abs)",      rgb: "203,134,255" },
};

// Shared per-entity color rule — used by the marquee (progress sliver, dots, expand
// rows) AND js/feature/map.js (streamColorRGB), so the two stay in sync instead of each having
// their own slightly-different logic.
// Returns an [r,g,b] array (not a string) to match js/feature/map.js's existing color contract
// (canvas fillStyle code there does `.join(",")` on these) — arrays auto-stringify to
// the same comma-joined form in template literals and CSS custom-property values, so
// this drops in unchanged everywhere the marquee itself uses it too.
const AUDIOBOOK_RGB = [203, 134, 255];
const MUSIC_RGB     = [131, 192, 42];
const SVC_RGB = {
  plex:     [229, 160, 13],
  jellyfin: [41, 171, 226],
  abs:      [203, 134, 255],
};
// Paused-stream gray, shared by every canvas-drawn surface that can't reference the
// live var(--text-lo) custom property directly (map.js/network.js draw to <canvas>,
// which doesn't participate in the CSS cascade — unlike the marquee's expanded rows,
// which use var(--text-lo) itself and so stay theme-reactive for free). Matches
// --text-lo's dark-theme value; not per-theme adaptive like SVC_RGB above, since that
// would mean threading a paused variant through all 19 PLATFORM_PALETTES entries for
// a color that's only ever a muted "ignore me" signal, not an identity color anyone
// needs to tell apart.
const PAUSED_RGB = [140, 140, 163];
// Content type always wins here — no platform exception. This is the "accent" color
// (icon glow, row highlight strip, progress sliver, dots): a music/audiobook entry
// reads as music/audiobook regardless of which platform it's playing on. The platform's
// own identity color (Plex gold, ABS purple, etc.) is shown separately via the
// "Plex"/"Jellyfin"/"ABS" text label itself (svcMeta.<id>.color, unconditional) — see
// entryHTML() in js/feature/np-bar-render.js — so you still always know which platform
// it's on either way.
