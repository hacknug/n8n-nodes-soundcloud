<img src="assets/icon.svg" width="64" height="64" alt="">

# n8n-nodes-soundcloud

[![Open on npmx.dev](https://npmx.dev/api/registry/badge/version/n8n-nodes-soundcloud)](https://npmx.dev/package/n8n-nodes-soundcloud)
[![Open on npmx.dev](https://npmx.dev/api/registry/badge/size/n8n-nodes-soundcloud)](https://npmx.dev/package/n8n-nodes-soundcloud)
[![Open on npmx.dev](https://npmx.dev/api/registry/badge/dependencies/n8n-nodes-soundcloud)](https://npmx.dev/package/n8n-nodes-soundcloud)
[![Open on npmx.dev](https://npmx.dev/api/registry/badge/downloads-month/n8n-nodes-soundcloud)](https://npmx.dev/package/n8n-nodes-soundcloud)
[![Open on npmx.dev](https://npmx.dev/api/registry/badge/license/n8n-nodes-soundcloud)](https://npmx.dev/package/n8n-nodes-soundcloud)
[![Open on npmx.dev](https://npmx.dev/api/registry/badge/vulnerabilities/n8n-nodes-soundcloud)](https://npmx.dev/package/n8n-nodes-soundcloud)
[![Open on npmx.dev](https://npmx.dev/api/registry/badge/deprecated/n8n-nodes-soundcloud)](https://npmx.dev/package/n8n-nodes-soundcloud)

Community node package for n8n that reads publicly liked SoundCloud tracks, playlists/albums and system playlists (stations).

## Contents

- **SoundCloud Trigger** — polls a public profile for new likes and emits them oldest-first.
- **SoundCloud** — fetch batches (or all remaining) liked items for backfills and workflows.

## Credentials

Create a **SoundCloud API** credential and pick one authentication mode:

### Personal Web Fallback (default, no app needed)

Uses SoundCloud's public website client ID to call its web API. Works without registering an app, but it is **unofficial, unsupported by SoundCloud, and may break or get rate-limited at any time**. Use it for personal automation only; it is not suitable as a published/verified community node. It can read public likes (tracks, playlists/albums) but cannot access system playlist stations.

### SoundCloud App

Requires **Client ID** and **Client Secret** from your own SoundCloud app. SoundCloud currently requires an active **Artist Pro** subscription to create an app. Uses the official OAuth 2.1 client-credentials flow and documented API endpoints.

Known limits of the app mode:

- Official likes endpoints allow **500 requests per 24 hours per app** (shared between polling and backfills).
- Not all likes are playable: blocked content is omitted by default unless **Include Blocked** is enabled.
- Client-credentials mode reads public data only. User-scoped OAuth (for private likes, guaranteed `liked_at`, or future write operations) is intentionally not implemented yet.

## Usage

### SoundCloud Trigger

1. Add your credential, set **Account** to a profile slug (e.g. `hack_nug`) or numeric user ID (e.g. `445857`).
2. Choose **Resource**: liked tracks, liked playlists/albums, or liked system playlists (stations; app credentials required).
3. Set n8n's **Poll Times** schedule (use every 30 minutes for real use; n8n defaults to Every Minute, which can exhaust SoundCloud's 500 likes requests/24h app quota), **Batch Size** (default 50, max 200) and optionally **Include Blocked**.

Behavior and caveats:

- The first poll establishes a **baseline** and emits nothing, so existing likes are not replayed. Use the **SoundCloud** node for historical backfill.
- New likes are emitted **oldest-first** in batches. Unprocessed likes stay in a pending queue and are never skipped in favor of newer ones.
- State is stored per workflow/node in n8n's static data. Changing the resource or account resets it.
- The trigger remembers a window of recently seen likes plus a latest-like timestamp (when available). Removing/unliking the most recent track does not break the cursor; if every remembered like disappears, re-add the node or briefly change/restore the account to reset state.
- Polling cannot see likes that are added and removed between polls.
- Delivery is emit-then-advance: if a downstream node fails, the trigger has already advanced its state. Make downstream actions idempotent (for example, dedupe by track ID) if this matters.

### Example workflows

- **New like notification:** `SoundCloud Trigger` (resource: Liked Track, account: `hack_nug`, Poll Times: every 30 minutes) → filter/format → notification node (Slack, email, etc.).
- **Archive likes in batches:** `SoundCloud` (resource: Liked Track, Return All Remaining off, Batch Size: 200) → storage node; run again to fetch the next batch. Enable Reset Cursor to start from the newest like again.
- **New liked playlists/albums:** `SoundCloud Trigger` with resource: Liked Playlist or Album → fetch or store playlist metadata.

### SoundCloud

- **Return All Remaining** off: returns one batch per execution (default 200, max 200) and saves the pagination position. Run the node again for the next batch. Toggle **Reset Cursor** to start over from the newest like.
- **Return All Remaining** on: reads every remaining page in one execution. Useful for small accounts; for ~20,000 likes this is ~80 MB of JSON, can be slow, and consumes lots of execution memory/storage.
- **Include Blocked** controls whether blocked/unplayable likes are emitted.
- Output items are normalized across both auth modes with fields including `resource`, `id`, `urn`, `title`, `user`, `permalink_url`, `artwork_url`, `duration`, `track_count`, `liked_at`, `blocked`, `access`, and `downloadable`.

## Development

```bash
vp install
vp run build
vp run lint
vp run test
```

(`vp` uses the pinned pnpm version from `package.json`. Use `vp` rather than an older global `pnpm` shim.)

To try the node in a local n8n instance:

```bash
vp run dev
```

`n8n-node dev` starts n8n with this node linked and reloads on changes (it uses Docker/Podman by default, or `--external-n8n` with a self-hosted instance).

## Disclaimer

This package is not affiliated with or endorsed by SoundCloud. Respect SoundCloud's API Terms of Use and copyright when using it.
