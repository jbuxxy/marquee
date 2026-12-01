# Activity feeds

Plex, Jellyfin and AudioBookShelf report what's playing on their own. Any other app can
join them by serving a small **now-playing feed**. Its streams then get the same live
treatment:

- a strand of its own in the header waveform, in the app's color;
- a stream count and a live wave on its Watch & Listen card;
- entries in the now-playing bar, the expanded panel and the detail popup;
- dots on the live map.

Emby and Subsonic servers (Navidrome, Gonic, Airsonic, Ampache…) don't need any of this:
add them under **Players** with their address and key (Subsonic: a user and password) and
Marquee reads what's playing from their own APIs.

## Setting it up

In **/admin → Apps**, open the app and look at **Live activity**. There are four ways in:

1. **Automatic.** When an app is saved, Marquee asks it for `/.well-known/now-playing`
   (see [Discovery](#discovery)). If it answers, its feed is turned on.
2. **Pair it.** If the app offers pairing, it shows a one-time code (LlamaAmp: Settings →
   Dashboards). Enter it and press **Pair**: Marquee trades the code for a feed key and
   gives the app its webhook address. Nothing to copy by hand.
3. **Feed by hand.** Under **Set it up by hand → Marquee reads its feed**, enter the
   **feed address** (it can be internal: only the Marquee server calls it) and a
   **key**, sent as `Authorization: Bearer <key>`. **Look for its feed** fills the address
   in from discovery.
4. **Push.** Under **Set it up by hand → It sends updates to Marquee**, save, then give
   the app the **webhook** address shown. The app POSTs the same format to it whenever
   playback changes (scripts, Home Assistant, anything that can't serve a feed). See
   [Push](#push).

Keys are stored on the server and never sent to browsers; leave a key field blank to
keep a saved key. An app's strand and its badge appear on the next page load. An app with
placement `none` (no card) still gets its strand, now-playing entries and map dots.

## The format

`GET <feed url>` returns JSON:

```json
{
  "sessions": [
    {
      "id": "a1b2",
      "user": "riley",
      "title": "Blue Train",
      "subtitle": "John Coltrane",
      "type": "music",
      "state": "playing",
      "position": 61000,
      "duration": 643000,
      "client": "Web",
      "device": "Kitchen speaker",
      "ip": "203.0.113.9",
      "artUrl": "/covers/a1b2.jpg"
    }
  ]
}
```

| Field | Required | Meaning |
|---|---|---|
| `id` | recommended | Stable per playback session. It keeps progress animations smooth between polls. |
| `user` | yes | The display name of whoever is playing. |
| `title` | yes | The track, book, film or episode. |
| `subtitle` | no | The artist (music), author (audiobook) or show (episode). |
| `type` | no | `music`, `audiobook`, `movie`, `episode` or `video` (the default). It picks the icon and accent color. |
| `state` | no | `playing` (the default), `paused` or `buffering`. |
| `position`, `duration` | no | Milliseconds. They drive the progress ring; the dashboard interpolates between polls. |
| `client`, `device` | no | Shown as "via Web on Kitchen speaker". |
| `ip` | no | The listener's public IP, which puts them on the map. |
| `artUrl` | no | Cover art, absolute or relative to the feed. It's proxied through Marquee, only from the feed's or the app's own origin, and sent with the key if it's on the feed's origin. |

Rules:
- Unknown fields are dropped.
- At most 50 sessions are read.
- Strings are truncated.
- Return an empty `sessions` array when nothing is playing.

## How it's polled and who sees what

Marquee fetches the feed itself:
- every 5 seconds while anyone has the dashboard open;
- every 60 seconds otherwise.

One failed poll keeps the last answer; two in a row clear the app's streams. Results
reach browsers over the same Server-Sent Events stream as the media servers, with the
same three viewer levels:

| Viewer | What they see |
|---|---|
| Guest (not signed in) | Activity only: titles hidden, user names pseudonymous, no artwork, devices or IPs. |
| Member | Titles and artwork; IPs are replaced by opaque tokens that only the map can resolve. |
| Owner | Everything. |

## Webhook

Every app with live activity gets a secret webhook address,
`/api/activity-hook/<app id>/<secret>`, shown in its settings and handed over when
pairing. The address itself is the credential: keep it private.

- `POST` with no body (or anything that isn't the format below): "something changed".
  Marquee re-reads the feed right away instead of at the next poll.

## Push

`POST <webhook>` with `Content-Type: application/json` and the same document a feed
serves:

```json
{ "sessions": [ { "id": "a1b2", "user": "riley", "title": "Blue Train", "type": "music", "state": "playing" } ] }
```

The sessions replace what Marquee had for that app and go through the same field list,
limits and redaction as a polled feed. Send an empty list when nothing plays. Without a
newer push, sessions are dropped after 3 minutes, so an app that goes away doesn't stay
"playing"; send an update at least every couple of minutes while something plays. Bodies
are limited to 64 KB. `artUrl` works as for feeds (only from the app's own origin).

This works for any app with live activity, not only ones set to push: a feed app can
push for instant updates and still be polled as the safety net.

## Discovery

An app advertises its feed at `/.well-known/now-playing`, under its own path first, then
at its origin's root:

```json
{
  "version": 1,
  "feed": "/api/now-playing",
  "auth": "bearer",
  "webhook": true,
  "pair": "/api/dashboards/pair",
  "history": "/api/now-playing/history"
}
```

| Field | Meaning |
|---|---|
| `feed` | Where the feed is. Required. |
| `auth` | `bearer` if the feed needs a key, else `none`. |
| `webhook` | `true` if the app calls a webhook when playback changes. |
| `pair` | Optional: where pairing codes are traded (below). |
| `history` | Optional: listening history (below). |

Every address must be on the app's own origin; others are ignored.

## Pairing

`POST <pair>` with JSON:

```json
{ "code": "123456", "name": "My Site", "webhookUrl": "https://dash.example.com/api/activity-hook/<id>/<secret>" }
```

`name` is the dashboard's site name, for the app to show. Answer `200` with
`{ "key": "<feed key>", "feed": "/api/now-playing" }` (`feed` optional, on the app's
origin), or an error status with `{ "error": "message" }`, which the admin sees. The
request carries `X-LlamaAmp: 1` for apps that check for it. Marquee stores the key, reads
the feed right away, and the app can call `webhookUrl` from then on.

## History

Players that keep listening history can share it for Activity Insights ("42 plays on
LlamaAmp this week", the top artist) and the heatmap (their plays join every view):

`GET <history>?from=<ms>&to=<ms>` with the feed's key, returning:

```json
{ "plays": [ { "user": "riley", "title": "Blue Train", "subtitle": "John Coltrane", "type": "music", "at": 1764460800000, "duration": 643000 } ] }
```

| Field | Meaning |
|---|---|
| `at` | When it was played, in milliseconds. Required; plays outside the window are ignored. |
| `duration` | How long it was listened to, in milliseconds. |
| `type` | `music`, `audiobook` or `video`. |
| `allDay` | `true` for a day's total without a time (e.g. audiobook listening): counted per day, left out of the hour-of-day view. |

Marquee reads at most 20,000 plays per request and caches each summary for 5 minutes.
Signed-in visitors see the summaries (counts, total time, the most-played artist or
title); guests don't.
