# SaberQueue — API Contract

Base URL: `https://bsr.weegeeday.com`

Authenticated host/mod endpoints accept the room secret via any of:
- Header: `X-Room-Secret: <secret>` (recommended)
- Header: `Authorization: Bearer <secret>`
- Query param: `?secret=<secret>` (used for WebSockets)

---

## 1. Create a Room (Beat Saber Mod on Startup)

```http
POST /api/rooms
```

**Response (`201 Created`):**
```json
{
  "key": "ABCD2345",
  "secret": "48-char-hex-secret",
  "manageUrl": "https://bsr.weegeeday.com/manage?key=ABCD2345&secret=48-char-hex-secret",
  "expiresAt": 1798724000000
}
```
- `key` is an 8-character uppercase room code (excluding ambiguous `0/O/1/I`).
- Rooms auto-expire after **12 hours**, when the Beat Saber mod explicitly closes the room, or **5 minutes** after the mod's WebSocket disconnects without reconnecting.

---

## 2. Live WebSocket Sync

### Beat Saber Mod Connection
```text
wss://bsr.weegeeday.com/api/rooms/<KEY>/ws?role=mod&secret=<SECRET>
```
Connecting with `role=mod` marks `modConnected: true` and cancels any pending disconnect grace timer.

### Viewer / Discord Activity Connection
```text
wss://bsr.weegeeday.com/api/rooms/<KEY>/ws
```

### Server → Client Messages
```json
{
  "type": "state",
  "state": {
    "roomKey": "ABCD2345",
    "open": true,
    "closed": false,
    "cooldownSeconds": 0,
    "maxPerUser": 0,
    "clientMods": {
      "noodle": true,
      "chroma": true,
      "mappingExtensions": true,
      "cinema": true
    },
    "modConnected": true,
    "createdAt": 1798680800000,
    "expiresAt": 1798724000000,
    "queue": [
      {
        "id": 1,
        "bsrKey": "25f",
        "title": "Reality Check Through The Skull",
        "mapper": "Rick",
        "coverUrl": "https://...",
        "duration": 192,
        "bpm": 180,
        "requesterId": "123456789",
        "requesterName": "Player",
        "requestedAt": 1798680900000,
        "position": 1,
        "status": "queued"
      }
    ]
  }
}
```
```json
{ "type": "room_closed", "reason": "closed_by_host" }
```

### Client → Server Keepalive
Send `"ping"` (or `{"type":"ping"}`); server replies `{"type":"pong","ts":...}`.

---

## 3. Room REST Endpoints

| Method | Path | Auth | Body / Query | Description |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/rooms/:key` | None | — | Get current public room state |
| `GET` | `/api/rooms/:key/verify` | Secret | — | Verify secret and return state |
| `POST` | `/api/rooms/:key/settings` | Secret | `{ open?, cooldownSeconds?, maxPerUser?, mods? }` | Update queue open/closed state, limits, and host installed mods |
| `POST` | `/api/rooms/:key/requests` | None | `{ bsrKey, title, mapper, coverUrl, duration, bpm, requiredMods?, requesterId, requesterName }` | Add song request (blocks duplicates, 30-min replay cooldown, & missing mods; enforces user cooldown & max per user) |
| `DELETE` | `/api/rooms/:key/requests/:id` | Secret OR `?requesterId=` | — | Remove song (host/mod can remove any; viewer can only remove their own queued item) |
| `POST` | `/api/rooms/:key/requests/:id/played` | Secret | `{ played?: boolean }` | Mark song as `played` (default) or back to `queued` (`played: false`) |
| `POST` | `/api/rooms/:key/requests/:id/move` | Secret | `{ direction: "up" \| "down" }` | Reorder queued song |
| `DELETE` | `/api/rooms/:key/close` | Secret | — | Close/end room immediately and disconnect all clients |

---

## 4. Manage Page URL

Beat Saber can open either format for the player:
- `https://bsr.weegeeday.com/manage?key=<KEY>&secret=<SECRET>` (returned directly in `manageUrl`)
- `https://bsr.weegeeday.com/manage?secret=<KEY>+<SECRET>` (also parsed automatically by `/manage`)

---

## 5. Discord Activity Instance Sync

Maps a Discord voice channel `instanceId` to a room code so everyone in the same Activity stays synced:
- `GET /api/instances/:instanceId` → `{ roomKey, linkedBy, updatedAt }`
- `POST /api/instances/:instanceId/link` → `{ roomKey, linkedBy }`
- `DELETE /api/instances/:instanceId/link` → unlinks room
- `WS /api/instances/:instanceId/ws` → pushes `{ type: "instance", roomKey, linkedBy, updatedAt }`
