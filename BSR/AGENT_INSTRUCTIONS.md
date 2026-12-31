# SaberQueue Mod Agent Instructions

You are building the **SaberQueue** Beat Saber mod in `BSR/`, forked from **Cherry** (MIT license, Copyright (c) 2021 Auros Nexus).

## 1. Rename & Attribution
- Rename the mod from `Cherry` to `SaberQueue` (solution/csproj, namespace, BSIPA `manifest.json` + all versioned manifests in `Cherry/Manifests/*/manifest.json`, config file name, UI titles).
- **Keep credit to Cherry** in `README.md` ("Based on Cherry by Auros Nexus") and **preserve the MIT license copyright line** (`Copyright (c) 2021 Auros Nexus`) in `LICENSE`.
- Remove Twitch/CatCore dependency if not needed (or keep it disabled behind a config toggle) — focus on SaberQueue as the request source.

## 2. Backend Contract (already live, do not modify `Discord/`)
Read `../Discord/API.md` for the full REST + WebSocket spec. Base URL: `https://bsr.weegeeday.com` (make it configurable in `Config.cs`).

**Important:** Always send a custom `User-Agent` header on every HTTP and WebSocket request (e.g. `SaberQueue-BeatSaber/1.0`) so Cloudflare does not block the default .NET HTTP client (Error 1010).

### Room Lifecycle
1. **On startup (or when starting a session):**
   - `POST /api/rooms` returns `{ key, secret, manageUrl, expiresAt }`.
   - `key` is the 8-character uppercase room code shown to the player (in the in-game UI so they can share it in Discord).
   - `secret` is the private token. Send it on all privileged calls via `X-Room-Secret: <secret>` (or `?secret=<secret>` for WebSocket).
   - Provide an **Open Manage Page** button in the mod UI that launches `manageUrl` in the player's default browser (`Process.Start`).
2. **Keep a live WebSocket open:**
   - `wss://bsr.weegeeday.com/api/rooms/<KEY>/ws?role=mod&secret=<SECRET>`
   - Send `"ping"` periodically (e.g. every 25s) to keep the connection alive.
   - Reconnect with backoff on transient drops (the server gives a 5-minute grace period before expiring the room on disconnect).
   - On disconnect/quit, call `DELETE /api/rooms/<KEY>/close` (with `X-Room-Secret`).
3. **Sync installed mods:**
   - Detect installed BSIPA plugins (`IPA.Loader.PluginManager`) for:
     - `NoodleExtensions` -> `noodle`
     - `Chroma` -> `chroma`
     - `MappingExtensions` -> `mappingExtensions`
     - `Cinema` -> `cinema`
   - Send `POST /api/rooms/<KEY>/settings` with `{ "mods": { "noodle": ..., "chroma": ..., "mappingExtensions": ..., "cinema": ... } }` on connect so the Discord Activity blocks maps requiring missing mods.

## 3. Wire Into Cherry's Architecture
- Implement `ICherryRequestSource` (`BSR/Cherry/Interfaces/ICherryRequestSource.cs`) as `SaberQueueRequestSource`:
  - Replace/swap `TwitchRequestSource` binding in `CherryCoreInstaller.cs`.
  - When receiving `{ "type": "state", "state": { queue, open, closed, ... } }` from the WebSocket:
    - Diff incoming `queued` items against previously seen IDs and raise `SongRequested` for new requests (using `GenericRequester` with `requesterId` / `requesterName` and `bsrKey`).
    - Raise `RequestCancelled` when a previously queued item is removed by the user or `/manage`.
  - When the player marks a song played, removes it, moves it, or toggles queue open/closed in-game, call the matching server endpoints:
    - `POST /api/rooms/:key/requests/:id/played` (`{ "played": true/false }`)
    - `DELETE /api/rooms/:key/requests/:id`
    - `POST /api/rooms/:key/requests/:id/move` (`{ "direction": "up" | "down" }`)
    - `POST /api/rooms/:key/settings` (`{ "open": true/false }`)
- When `room_closed` arrives on the WebSocket, clear the active session and surface a clear status message in the in-game UI.

## 4. In-Game UI
- Show the active **8-character Room Code** clearly with a **Copy Code** button and an **Open /manage** button (using `manageUrl`).
- Show connection status (`Connected` / `Reconnecting` / `Offline`).
- Add a **Start / End Session** button if not auto-starting on boot.

## 5. Testing
- You can test the backend contract live against `https://bsr.weegeeday.com` or compare behavior against `../Discord/tools/simulate_bsr.py`.
