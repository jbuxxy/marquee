# Configuration reference

Every setting can come from an environment variable **or** Settings (on the
dashboard for the owner, or at `/admin`). When an environment variable is set, it wins
and Settings shows that field as read-only ("managed by environment"); otherwise it's
editable there and saved in Marquee's database (SQLite in `/config`, or Postgres with
`DATABASE_URL`).

## Required before the dashboard unlocks

| Setting | Env var | Notes |
|---|---|---|
| Seerr URL | `SEERR_URL` | Overseerr or Jellyseerr base URL |
| Seerr API key | `SEERR_KEY` | Found in Seerr's Settings → General |
| Plex URL | `PLEX_URL` | At least one of Plex or Jellyfin is required |
| Plex token | `PLEX_TOKEN` | See Plex's docs for "Finding an authentication token" |
| Jellyfin URL | `JELLYFIN_URL` | At least one of Plex or Jellyfin is required |
| Jellyfin API key | `JELLYFIN_KEY` | Created under Jellyfin's Dashboard → API Keys |

Until Seerr and at least one media server are configured — by env var or by
finishing the setup wizard at `/setup` — every visit to `/` redirects to the
wizard instead of showing a dashboard with nothing on it.

## Optional integrations

| Setting | Env var | Notes |
|---|---|---|
| AudioBookShelf URL / key | `ABS_URL` / `ABS_KEY` | Adds an ABS watch-card, search, Recently Added (audiobooks), and now-playing support |
| Tautulli URL / key | `TAUTULLI_URL` / `TAUTULLI_KEY` | Activity insights + heatmap, sourced from Plex playback history |
| Jellystat URL / key | `JELLYSTAT_URL` / `JELLYSTAT_KEY` | Same activity insights + heatmap, sourced from Jellyfin playback history — Tautulli's counterpart for Jellyfin. If both Tautulli and Jellystat are configured, whichever tracks the preferred/primary media server (below) wins. |
| TMDB read access token | `TMDB_READ_TOKEN` | Enriches now-playing/search detail with posters, ratings, overviews |
| Trakt client ID | `TRAKT_CLIENT_ID` | Enriches the "Coming Soon" digital-release-dates strip (see below) — optional even when that feature is on |
| Llibro URL / API key | `LLIBRO_URL` / `LLIBRO_API_KEY` | Adds an Audiobooks request card, and audiobook recommendations from Llibro's feed (per Plex visitor where Llibro knows them, else the household's). The key is in Llibro → Settings → General. `LLIBRO_PUBLIC_URL` sets the card's link and where book cards open. |
| Last.fm API key | `LASTFM_API_KEY` | Optional artist bios in music detail popups (genres come from MusicBrainz without a key) |

These are entirely optional. Leaving them unset simply hides the
corresponding card/feature — nothing else breaks.

## Visitor sign-in (Plex / Jellyfin)

Visitors can sign in with the Plex or Jellyfin account they already use for
your server. The "Sign in" button only offers the provider(s) you configured.

- **Plex:** standard Plex sign-in (a PIN flow in a pop-up). The account must
  own or have been shared your server; any other plex.tv account is refused.
- **Jellyfin:** username and password for an account on your Jellyfin server.

What a visitor sees depends on their tier:

| Tier | Who | Sees |
|---|---|---|
| Guest | Not signed in | Activity with titles hidden, anonymous names; no search, stats, map, or requests |
| Member | Signed in | Real titles, search, stats, map, recommendations, and requests made **as their own Seerr user**. Viewers' IP addresses are replaced with opaque tokens, and file paths and email addresses are removed |
| Owner | The `/admin` session, the Plex account that owns the server, or a Jellyfin administrator | Everything, unredacted |

Requests go through Seerr as the visitor's own Seerr user, so Seerr's own
permissions, quotas and auto-approve rules apply. A visitor whose account was
never imported into Seerr gets a message asking them to contact you.

Sessions last 30 days from last use (180 days at most) and are re-checked
against Plex/Jellyfin daily, so revoking someone's access there signs them
out here too.

| Setting | Env var | Notes |
|---|---|---|
| Plex client identifier | `PLEX_CLIENT_IDENTIFIER` | Optional. Generated and saved on first use |
| Visitor session secret | `VISITOR_SESSION_SECRET` | Auto-generated and persisted to `/config/visitor-session-secret` if unset |

## Live updates (webhooks)

Now-playing updates reach browsers instantly over a server-sent event stream.
Jellyfin needs nothing extra (marquee polls it every few seconds while anyone
has the page open). For Plex and Seerr, paste the webhook URLs shown in
`/admin` into each app:

- **Plex:** Settings → Webhooks → add `https://<your marquee>/api/webhooks/plex/<secret>`
  (Plex Pass required; without it marquee still refreshes every 30 seconds).
- **Seerr:** Settings → Notifications → Webhook → `https://<your marquee>/api/webhooks/seerr/<secret>`.

The secret in each URL is generated on first boot. Treat the URLs like
passwords.

## Library exclusions

Set from `/admin` → Media server. Hide whole Plex or Jellyfin libraries (home
videos, for example) from Recently Added and recommendations. Now playing and
search are deliberately left alone: whatever is playing still shows (with its
waveform), and signed-in visitors can still find anything they have access to.

## Preferred media server

Only meaningful once **both** Plex and Jellyfin are configured — otherwise
whichever one you have is used automatically. Set from `/admin` → Media
server. Controls which server wins for features that need a single answer:
matching a "available" Seerr request to a real item, Recently Added
categories, and which activity tracker (Tautulli vs Jellystat) is used when
both are configured.

There's no env var for this — it's admin-settings only, since it only
matters after both servers are already set up.

## Live map & privacy

Off by default. Set from `/admin` → Map & privacy.

| Setting | Env var | Notes |
|---|---|---|
| Enable live map | `ENABLE_GEO_MAP` | `true`/`false`. Looks up approximate viewer locations over HTTPS with ipwho.is (GeoJS as fallback). Only the network part of each address is sent (IPv4 /24, IPv6 /48), never a full IP; results are cached for a day. Opt-in, independent of whether a home location is set. |
| Home latitude | `HOME_LAT` | Optional, even with the map enabled |
| Home longitude | `HOME_LON` | Optional, even with the map enabled |
| Home city (label only) | `HOME_CITY` | Optional, cosmetic |

If no home location is set, the live map simply plots remote/client stream
locations with no home marker or arcs — it still works, just without that
one enrichment. The activity heatmap's "Geo Map" tab is also gated on this
same toggle.

## Digital release dates ("Coming Soon")

Off by default. Set from `/admin` → Digital release dates
(`ENABLE_DIGITAL_RELEASE_DATES` env var). Adds a "Coming Soon" strip of
upcoming digital releases for your pending Seerr requests, sourced from
BingeBase (no credentials needed) and optionally cross-checked against Trakt
(`TRAKT_CLIENT_ID` above) for more accurate dates.

Each item's date is chosen in this order: a confirmed digital/physical date
(shown up to 60 days ahead), otherwise an estimate of theatrical release + 90
days (shown once the film is in theatres), otherwise "Requested".

## Display & privacy toggles

Set from `/admin` → Display.

| Setting | Env var | Values | Notes |
|---|---|---|---|
| Anonymize usernames | `ANONYMIZE_USERS` | `optional` (default) / `always` / `never` | `optional` masks usernames by default but lets each visitor's browser turn it off for themselves; `always`/`never` force the behavior and hide the toggle entirely |
| Enable seasonal effects | `ENABLE_SEASONAL_EFFECTS` | `true` (default) / `false` | Calendar-driven holiday flair, with a manual override to a specific holiday or off |
| Enable extra themes | `ENABLE_EXTRA_THEMES` | `true` (default) / `false` | When off, the theme picker only offers Dark and Light |

## Apps

Everything on the dashboard is an app, set from `/admin` → Apps. The editor groups them
by what they are:

| Group | What's in it |
|---|---|
| Requesters | Seerr, Llibro, DJ Llama, or any site where people ask for things |
| Players | Plex, Jellyfin, AudioBookShelf, Emby, any Subsonic server (Navidrome, Gonic, Airsonic, Ampache…), LlamaAmp, or any app with a now-playing feed |
| Stats | Tautulli and Jellystat: history for Activity Insights and the heatmap |
| Other apps | Mealie, Homepage, your own tools |

Each group's **Add** button offers the apps Marquee knows that aren't added yet, plus
"Something else" (any address). Open an app to change:

- **Card**: name, address, a one-line description, where it shows (Request row, Watch &
  Listen, Bottom bar, or No card), logo and color.
- **Connection**: how the server reaches it, with a **Test** button. For the built-ins
  (Seerr, Plex, Jellyfin, AudioBookShelf, Llibro, Tautulli, Jellystat) these are the same
  fields as the Services tab; ones set by environment variables are read-only. Emby, DJ
  Llama (URL and API key) and Subsonic servers (URL, user and password) keep their
  connection with the app. Keys are stored on the server and never sent to browsers.
- **Live activity** (players): see [ACTIVITY.md](ACTIVITY.md). Apps that publish
  `/.well-known/now-playing` are found when saved; pair them with a code from the app,
  enter a feed by hand, or let the app push updates. Emby and Subsonic servers are read
  with their own APIs, no feed needed.
- **Open media with it** (players): see below.

Built-ins can be switched off but not removed. **Disconnect** clears a built-in's
address and key.

**Logos and colors.** Filled in from the app's name or address, using
[Dashboard Icons](https://github.com/homarr-labs/dashboard-icons) (full color) and
[Simple Icons](https://simpleicons.org) (brand marks and colors). You can search for
another logo, use the app's own site icon, use a Material Design icon (`mdi:name`),
**upload** your own image (PNG, JPEG, WebP or SVG, up to 512 KB), or pick any color;
with no color set, the one in the logo is used. Marquee downloads each
logo once and serves it itself.

**Colors** (top of the Apps tab, or `COLOR_MODE`):

| Mode | Cards, waves and the now-playing bar |
|---|---|
| Theme colors (`theme`, default) | Follow the theme you're viewing. Built-ins keep each theme's tuned styling; other apps take colors generated from the theme's palette. |
| App colors (`app`) | Each app keeps its own color in every theme, and Plex, Jellyfin and AudioBookShelf their brand colors. |

**Import from another dashboard.** **Import from another dashboard** reads:

| From | File |
|---|---|
| [Homepage](https://gethomepage.dev) | `services.yaml` (or `bookmarks.yaml`) |
| [Dashy](https://dashy.to) | `conf.yml` |
| [Homarr](https://homarr.dev) | an export (JSON) |
| Marquee | **Export apps** from another Marquee |

You see what was found before anything is added and pick which to keep and where
each shows. Homepage widgets tell Marquee what an app is: a Tautulli, Emby or
Navidrome widget arrives as that app with its address and key; an Overseerr or
Jellyseerr one as Seerr. Keys written as templates (`{{HOMEPAGE_VAR_…}}`) aren't
imported (add the key afterwards), Navidrome's widget token can't be used for its
password, and apps already on the dashboard are skipped. A built-in that isn't set up
yet is set up from the widget's address and key.

**Open media with an app.** An app can take over audiobook and music links: every
"open" link for an AudioBookShelf item (search, Recently Added, now playing) and for a
Plex album or track then goes to that app instead of AudioBookShelf or Plexamp. Enter
paths that are added to the app's address, with placeholders `{absItemId}`,
`{plexAlbumId}` and `{plexItemId}`. For LlamaAmp: audiobooks `/books/abs/{absItemId}`,
music `/albums/{plexAlbumId}`. If the app is installed as a PWA, Chrome, Edge and Android
open these links in it (iOS opens them in Safari).

**Music recommendations.** Adding a DJ Llama app with its
API key turns on the Music pill in New Recommendations: DJ Llama's own recommendation
queue, each card opening that album or artist in DJ Llama ready to request. The "based
on" line shows the visitor's own recent Plex artists.

## Guides

Set from `/admin` → Apps → Guides. A row of pills under the cards: how-tos for your
viewers (streaming setup, apps, audio). None ship with Marquee. Each guide has:

- a label and an optional sub-label (e.g. "Stream Guide" / "Roku · Fire TV · Apple TV");
- what it opens: a **PDF** uploaded here (up to 10 MB) or a **link** to any page;
- an icon: a [Tabler icon](https://tabler.io/icons) (`ti:device-tv`), or a Dashboard
  Icons / Simple Icons logo (`di:name`, `si:name`);
- a color: one of the theme's palette colors (they follow the theme), any color, or
  automatic (the next palette color).

Reorder them with the arrows; rename one without re-uploading its PDF. PDFs are served
at `/guides/<id>`. A separate "Need access?" pill shows when you enter a contact: an
email address (a mail link), a link, or a short message. Leave it blank to hide it.

## Public-facing links

Each media/request service has a separate, optional "public URL" used only
for the card's "Open" link (e.g. `https://plex.example.com`), independent of
the internal URL marquee uses to talk to it server-side (e.g.
`http://192.168.1.20:32400`). If unset, the card just won't show an "Open"
link.

| Setting | Env var |
|---|---|
| Seerr public URL | `SEERR_PUBLIC_URL` |
| Plex public URL | `PLEX_PUBLIC_URL` |
| Jellyfin public URL | `JELLYFIN_PUBLIC_URL` |
| AudioBookShelf public URL | `ABS_PUBLIC_URL` |

## Branding

Set a custom site name, logo, and favicon via env var or the admin UI
(`/admin` → Branding, accepts PNG/JPG/SVG for the logo and ICO/PNG for the
favicon, 2MB max). Leave everything unset to use the shipped generic
defaults.

The logo additionally supports independently-optional light/dark variants:
upload just a dark-theme variant, just a light one, both, or neither — any
variant left unset falls back to the single base logo, which itself falls
back to the shipped default.

| Setting | Env var |
|---|---|
| Site name | `SITE_NAME` |
| Tagline (under the logo) | admin UI only |
| Theme | `THEME` — `dark` or `light`: the starting theme for guests and first visits. Signed-in visitors can pick any of the 19 themes (or Random) unless extra themes are turned off |

## Admin access & security

Settings are at `/admin`, or from the dashboard: signed in as the owner, open the
**Owner** badge (top corner) or **Signed in as …** (bottom bar) and choose **Settings**, or
press the gear in the bottom bar. They open over the dashboard; closing them after a
change reloads the page to show it. The owner is whoever signs in with the owner code
(behind the crown), with the Plex account that owns the server, or as a Jellyfin
administrator: that sign-in is also the settings sign-in, and signing out ends both. The
admin password is for `/admin` directly, e.g. before anyone has signed in.

| Setting | Env var | Notes |
|---|---|---|
| Admin password | `ADMIN_PASSWORD` | Hashed on first boot; if unset, marquee generates one and prints it once to `docker logs` |
| Admin password hash | `ADMIN_PASSWORD_HASH` | Advanced: bring your own `scrypt$...` hash instead |
| Owner authenticator secret | `OWNER_TOTP_SECRET` | Optional. Base32 TOTP secret for the owner's code sign-in; normally set up in `/admin` → Security instead |
| Session signing secret | `SESSION_SECRET` | Auto-generated and persisted to `/config/session-secret` if unset |
| Trust reverse proxy | `TRUST_PROXY` | Set to `true` only behind a reverse proxy that sets `X-Forwarded-Proto` and `X-Real-IP`. Over HTTPS, cookies then get the `Secure` flag and `__Host-` prefix, and login rate limits use the visitor's real IP instead of the proxy's |

See [SECURITY.md](SECURITY.md) for the reasoning behind these defaults.

## Networking

| Setting | Env var | Default |
|---|---|---|
| Port the server listens on | `PORT` | `8080` |
| Config/data directory | `MARQUEE_CONFIG_DIR` | `/config` |
| Postgres instead of SQLite | `DATABASE_URL` (or `DATABASE_URL_FILE`) | unset: SQLite at `/config/marquee.db` |

## Persisted state layout

Everything writable lives under the `/config` volume:

```
/config/marquee.db         # SQLite: settings (service credentials, admin password
                           # hash, every toggle above), apps, visitor sessions.
                           # With DATABASE_URL these live in Postgres instead.
/config/session-secret     # auto-generated admin session signing key
/config/visitor-session-secret  # auto-generated visitor session signing key
/config/branding/          # uploaded logo/favicon (+ light/dark variants), if any
/config/guides/            # uploaded guide PDFs
/config/icon-cache/        # downloaded app logos
```

A `settings.json` from before the database is imported on first start and kept as
`settings.json.imported`.

Back this volume up if you want to preserve settings across a full
reinstall — it's the only stateful part of the container.
