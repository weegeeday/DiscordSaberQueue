# SaberQueue

Discord Activity and Cloudflare Workers backend for requesting Beat Saber songs with friends in a voice channel.

- **Discord Activity (`/`):** Links to a Beat Saber room with an 8-character code (synced across everyone in the same voice channel), searches BeatSaver, plays audio previews, shows map metadata and difficulties, and updates the queue live over WebSockets.
- **Host Manage Page (`/manage`):** Browser control panel opened by the Beat Saber mod to copy the room code, open/close the queue, set cooldown and per-user limits, sync installed mods, reorder/mark-played/remove songs, and end the session.
- **Backend (`worker/`):** Cloudflare Worker with SQLite-backed Durable Objects (free tier, WebSocket Hibernation). Rooms expire automatically after 12 hours, 5 minutes after Beat Saber disconnects, or when the host ends the session.

See [API.md](./API.md) for the Beat Saber mod REST and WebSocket contract.

## Features

- Search BeatSaver by title/artist, paste a `!bsr` key, or paste a BeatSaver URL
- Filter by Ranked, Curated, Verified, Chroma, Noodle, and NPS range, with sort options and infinite scroll
- Inline audio previews and song detail modal (rating, BPM, duration, difficulty NPS chips, description)
- Automatic duplicate blocking, 30-minute played-song cooldown, per-user cooldown and queue limits
- Host installed-mod syncing (blocks maps requiring missing Noodle Extensions, Chroma, Mapping Extensions, or Cinema)
- Self-removal for a user's own pending requests
- Mobile-friendly layout with Songs / Queue tabs

## Local Development

```bash
npm install
npm run dev      # Vite frontend on http://localhost:5173 (proxies /api -> 8787, /beatsaver, /beatsaver-cdn)
npm run cf:dev   # Build + local Wrangler Worker on http://localhost:8787
```

Copy `.env.example` to `.env` for local Vite dev, and create `.dev.vars` with `DISCORD_CLIENT_SECRET=...` for local Worker testing.

A Python Tkinter mod simulator is available in [`tools/simulate_bsr.py`](./tools/simulate_bsr.py) for testing rooms and queues without Beat Saber.

## Self-Hosting

1. Deploy `Discord/` to Cloudflare Workers using `wrangler.jsonc` (`npm run deploy` or Cloudflare Workers Builds with root path `Discord`, build command `npm run build`, deploy command `npx wrangler deploy`).
2. Set `DISCORD_CLIENT_SECRET` as a Worker secret and your own Discord application ID in `VITE_DISCORD_CLIENT_ID`.
3. In your own Discord Developer Portal app, add OAuth2 redirect `https://<YOUR_APP_ID>.discordsays.com` and URL Mappings for `/beatsaver` (`api.beatsaver.com`), `/beatsaver-cdn` (`cfcdn.beatsaver.com`), and `/` (your Worker hostname), in that order.

## Links

- Privacy Policy: `https://bsr.weegeeday.com/privacy`
- Terms of Service: `https://bsr.weegeeday.com/tos`
- BeatSaver: `https://beatsaver.com`
