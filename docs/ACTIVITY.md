# Activity feeds

Plex, Jellyfin and AudioBookShelf report what's playing on their own. Any other app can
join them by serving a small **now-playing feed**. Its streams then get the same live
treatment:

- a strand of its own in the header waveform, in the app's color;
- a stream count and a live wave on its Watch & Listen card;
- entries in the now-playing bar, the expanded panel and the detail popup;
- dots on the live map.

## Setting it up

In **/admin → Apps**, open the app and expand **Live activity**. Enter:

- **Feed URL:** where Marquee fetches the feed, e.g. `http://llamaamp:3000/api/now-playing`. It can be an internal address, because only the Marquee server calls it.
- **Key:** optional. It's sent as `Authorization: Bearer <key>`. It is stored on the server and never sent to browsers; leave the field blank to keep a saved key.

An app's strand and its badge appear on the next page load. An app with placement
`none` (no card) still gets its strand, now-playing entries and map dots.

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
