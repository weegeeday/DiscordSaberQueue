import { DurableObject } from 'cloudflare:workers';

const ROOM_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MOD_DISCONNECT_GRACE_MS = 5 * 60 * 1000; // 5 minutes
const PLAYED_SONG_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  if (bufA.length !== bufB.length) return false;
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

function normalizeBsrKey(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getSecretFromRequest(request, url) {
  const header = request.headers.get('X-Room-Secret');
  if (header) return header.trim();

  const auth = request.headers.get('Authorization');
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }

  const query = url.searchParams.get('secret');
  if (query) return query.trim();

  return '';
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Room-Secret',
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(),
    },
  });
}

export class RoomDurableObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ensureSchema();
  }

  ensureSchema() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        room_key TEXT NOT NULL,
        secret TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        is_open INTEGER NOT NULL DEFAULT 1,
        cooldown_seconds INTEGER NOT NULL DEFAULT 0,
        max_per_user INTEGER NOT NULL DEFAULT 0,
        mod_connected INTEGER NOT NULL DEFAULT 0,
        closed INTEGER NOT NULL DEFAULT 0,
        client_mods TEXT
      );

      CREATE TABLE IF NOT EXISTS queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bsr_key TEXT NOT NULL,
        title TEXT NOT NULL,
        mapper TEXT NOT NULL DEFAULT '',
        cover_url TEXT NOT NULL DEFAULT '',
        duration INTEGER NOT NULL DEFAULT 0,
        bpm REAL NOT NULL DEFAULT 0,
        requester_id TEXT NOT NULL,
        requester_name TEXT NOT NULL,
        requested_at INTEGER NOT NULL,
        position INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        played_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS user_cooldowns (
        user_id TEXT PRIMARY KEY,
        last_requested_at INTEGER NOT NULL
      );
    `);

    // Migrate existing rooms created before client_mods / played_at were added
    try {
      this.sql.exec('ALTER TABLE meta ADD COLUMN client_mods TEXT');
    } catch {
      // Column already exists
    }
    try {
      this.sql.exec('ALTER TABLE queue ADD COLUMN played_at INTEGER');
    } catch {
      // Column already exists
    }
  }

  parseClientMods(meta) {
    if (!meta?.client_mods) return null;
    try {
      const parsed = JSON.parse(meta.client_mods);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // Ignore malformed JSON
    }
    return null;
  }

  normalizeModsInput(raw) {
    if (raw === null) return null;
    if (!raw || typeof raw !== 'object') return undefined;
    return {
      noodle: Boolean(raw.noodle),
      chroma: Boolean(raw.chroma),
      mappingExtensions: Boolean(raw.mappingExtensions),
      cinema: Boolean(raw.cinema),
    };
  }

  getMeta() {
    const rows = this.sql.exec('SELECT * FROM meta WHERE id = 1').toArray();
    return rows[0] ?? null;
  }

  isActive(meta) {
    if (!meta || meta.closed) return false;
    return Date.now() < meta.expires_at;
  }

  buildPublicState() {
    const meta = this.getMeta();
    if (!meta) return null;

    const queue = this.sql
      .exec('SELECT * FROM queue ORDER BY position ASC, id ASC')
      .toArray()
      .map((row) => ({
        id: row.id,
        bsrKey: row.bsr_key,
        title: row.title,
        mapper: row.mapper,
        coverUrl: row.cover_url,
        duration: row.duration,
        bpm: row.bpm,
        requesterId: row.requester_id,
        requesterName: row.requester_name,
        requestedAt: row.requested_at,
        position: row.position,
        status: row.status,
        playedAt: row.played_at ?? null,
      }));

    return {
      roomKey: meta.room_key,
      open: Boolean(meta.is_open),
      closed: Boolean(meta.closed) || Date.now() >= meta.expires_at,
      cooldownSeconds: meta.cooldown_seconds,
      maxPerUser: meta.max_per_user,
      clientMods: this.parseClientMods(meta),
      modConnected: this.countModSockets() > 0,
      createdAt: meta.created_at,
      expiresAt: meta.expires_at,
      queue,
    };
  }

  countModSockets() {
    let count = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment();
      if (attachment?.role === 'mod') count++;
    }
    return count;
  }

  broadcast(payload) {
    const message = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(message);
      } catch {
        // Ignore broken sockets; runtime will clean them up.
      }
    }
  }

  broadcastState() {
    const state = this.buildPublicState();
    if (!state) return;
    this.broadcast({ type: 'state', state });
  }

  hasValidSecret(request, url) {
    const meta = this.getMeta();
    if (!meta) return false;
    const provided = getSecretFromRequest(request, url);
    return timingSafeEqual(provided, meta.secret);
  }

  async scheduleNextAlarm(expiresAt, extraDeadline = null) {
    const target = extraDeadline ? Math.min(expiresAt, extraDeadline) : expiresAt;
    await this.ctx.storage.setAlarm(target);
  }

  async closeRoom(reason = 'closed') {
    const meta = this.getMeta();
    if (meta) {
      this.sql.exec('UPDATE meta SET closed = 1, is_open = 0 WHERE id = 1');
    }
    this.broadcast({ type: 'room_closed', reason });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1000, 'Room closed');
      } catch {
        // Ignore close errors.
      }
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.ensureSchema();
  }

  async alarm() {
    await this.closeRoom('expired');
  }

  async fetch(request) {
    this.ensureSchema();
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    // Internal init route called by worker/index.js when creating a new room
    if (path === '/init' && request.method === 'POST') {
      const existing = this.getMeta();
      if (this.isActive(existing)) {
        return json({ error: 'Room already exists.' }, 409);
      }

      const body = await request.json();
      const now = Date.now();
      const expiresAt = now + ROOM_TTL_MS;

      this.sql.exec('DELETE FROM queue');
      this.sql.exec('DELETE FROM user_cooldowns');
      this.sql.exec('DELETE FROM meta');
      this.sql.exec(
        `INSERT INTO meta (id, room_key, secret, created_at, expires_at, is_open, cooldown_seconds, max_per_user, mod_connected, closed)
         VALUES (1, ?, ?, ?, ?, 1, 0, 0, 0, 0)`,
        body.roomKey,
        body.secret,
        now,
        expiresAt,
      );

      await this.scheduleNextAlarm(expiresAt);
      return json({ ok: true, state: this.buildPublicState() }, 201);
    }

    const meta = this.getMeta();
    if (!this.isActive(meta)) {
      return json({ error: 'Room not found or expired.' }, 404);
    }

    if (path === '/ws' && request.headers.get('Upgrade') === 'websocket') {
      const role = url.searchParams.get('role') || 'viewer';
      const isPrivilegedRole = role === 'host' || role === 'mod';

      if (isPrivilegedRole && !this.hasValidSecret(request, url)) {
        return json({ error: 'Invalid room secret.' }, 401);
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);

      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ role: isPrivilegedRole ? role : 'viewer' });

      if (role === 'mod') {
        // Cancel any pending disconnect grace timer by resetting to room TTL expiry
        await this.scheduleNextAlarm(meta.expires_at);
        this.broadcastState();
      }

      server.send(JSON.stringify({ type: 'state', state: this.buildPublicState() }));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (path === '/state' && request.method === 'GET') {
      return json(this.buildPublicState());
    }

    if (path === '/verify' && request.method === 'GET') {
      if (!this.hasValidSecret(request, url)) {
        return json({ error: 'Invalid room secret.' }, 401);
      }
      return json({ ok: true, state: this.buildPublicState() });
    }

    if (path === '/settings' && request.method === 'POST') {
      if (!this.hasValidSecret(request, url)) {
        return json({ error: 'Unauthorized: invalid room secret.' }, 401);
      }

      const body = await request.json();
      const nextOpen =
        typeof body.open === 'boolean' ? (body.open ? 1 : 0) : meta.is_open;
      const nextCooldown =
        Number.isFinite(body.cooldownSeconds) && body.cooldownSeconds >= 0
          ? Math.min(3600, Math.floor(body.cooldownSeconds))
          : meta.cooldown_seconds;
      const nextMaxPerUser =
        Number.isFinite(body.maxPerUser) && body.maxPerUser >= 0
          ? Math.min(50, Math.floor(body.maxPerUser))
          : meta.max_per_user;
      const normalizedMods =
        'mods' in body ? this.normalizeModsInput(body.mods) : undefined;
      const nextModsJson =
        normalizedMods === undefined
          ? meta.client_mods ?? null
          : normalizedMods === null
            ? null
            : JSON.stringify(normalizedMods);

      this.sql.exec(
        'UPDATE meta SET is_open = ?, cooldown_seconds = ?, max_per_user = ?, client_mods = ? WHERE id = 1',
        nextOpen,
        nextCooldown,
        nextMaxPerUser,
        nextModsJson,
      );

      this.broadcastState();
      return json(this.buildPublicState());
    }

    if (path === '/requests' && request.method === 'POST') {
      if (!meta.is_open) {
        return json({ error: 'The queue is currently closed.' }, 403);
      }

      const body = await request.json();
      const bsrKey = normalizeBsrKey(body?.bsrKey);
      const title = String(body?.title ?? '').trim().slice(0, 140);
      const mapper = String(body?.mapper ?? '').trim().slice(0, 80);
      const coverUrl = String(body?.coverUrl ?? '').trim().slice(0, 300);
      const duration = Number.isFinite(body?.duration) ? Math.max(0, Math.floor(body.duration)) : 0;
      const bpm = Number.isFinite(body?.bpm) ? Math.max(0, Number(body.bpm)) : 0;
      const requesterId = String(body?.requesterId ?? '').trim().slice(0, 64);
      const requesterName = String(body?.requesterName ?? 'Unknown').trim().slice(0, 64);

      if (!bsrKey || !title || !requesterId) {
        return json({ error: 'Missing required song request fields.' }, 400);
      }

      // Enforce host installed mods if the Beat Saber mod / host reported them
      const clientMods = this.parseClientMods(meta);
      const requiredMods = Array.isArray(body?.requiredMods)
        ? body.requiredMods.filter((m) => typeof m === 'string')
        : [];
      if (clientMods && requiredMods.length > 0) {
        const modLabels = {
          noodle: 'Noodle Extensions',
          chroma: 'Chroma',
          mappingExtensions: 'Mapping Extensions',
          cinema: 'Cinema',
        };
        const missing = requiredMods.filter((m) => m in clientMods && !clientMods[m]);
        if (missing.length > 0) {
          const names = missing.map((m) => modLabels[m] || m).join(', ');
          return json({ error: `Host is missing required mod(s): ${names}.` }, 400);
        }
      }

      // Check duplicate among queued items
      const dup = this.sql
        .exec("SELECT id FROM queue WHERE bsr_key = ? AND status = 'queued' LIMIT 1", bsrKey)
        .toArray();
      if (dup.length > 0) {
        return json({ error: `Map !bsr ${bsrKey} is already in the queue.` }, 409);
      }

      // Check 30-minute cooldown for recently played maps
      const now = Date.now();
      const recentPlayed = this.sql
        .exec(
          "SELECT played_at FROM queue WHERE bsr_key = ? AND status = 'played' AND played_at IS NOT NULL ORDER BY played_at DESC LIMIT 1",
          bsrKey,
        )
        .toArray();
      if (recentPlayed.length > 0) {
        const elapsed = now - Number(recentPlayed[0].played_at);
        const remainingMs = PLAYED_SONG_COOLDOWN_MS - elapsed;
        if (remainingMs > 0) {
          const mins = Math.ceil(remainingMs / 60000);
          return json(
            { error: `Map !bsr ${bsrKey} was played recently. Try again in ${mins} min.` },
            429,
          );
        }
      }

      // Enforce max queued songs per user
      if (meta.max_per_user > 0) {
        const countRows = this.sql
          .exec(
            "SELECT COUNT(*) AS count FROM queue WHERE requester_id = ? AND status = 'queued'",
            requesterId,
          )
          .toArray();
        const count = Number(countRows[0]?.count ?? 0);
        if (count >= meta.max_per_user) {
          return json(
            { error: `Limit reached: you can have at most ${meta.max_per_user} queued song(s).` },
            429,
          );
        }
      }

      // Enforce cooldown per user
      if (meta.cooldown_seconds > 0) {
        const cdRows = this.sql
          .exec('SELECT last_requested_at FROM user_cooldowns WHERE user_id = ?', requesterId)
          .toArray();
        const last = Number(cdRows[0]?.last_requested_at ?? 0);
        const remainingMs = meta.cooldown_seconds * 1000 - (now - last);
        if (last > 0 && remainingMs > 0) {
          const secs = Math.ceil(remainingMs / 1000);
          return json(
            { error: `Cooldown active. Try again in ${secs}s.` },
            429,
          );
        }
      }

      const maxPosRow = this.sql
        .exec('SELECT COALESCE(MAX(position), 0) AS max_pos FROM queue')
        .toArray();
      const nextPos = Number(maxPosRow[0]?.max_pos ?? 0) + 1;

      this.sql.exec(
        `INSERT INTO queue (bsr_key, title, mapper, cover_url, duration, bpm, requester_id, requester_name, requested_at, position, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued')`,
        bsrKey,
        title,
        mapper,
        coverUrl,
        duration,
        bpm,
        requesterId,
        requesterName,
        now,
        nextPos,
      );

      this.sql.exec(
        `INSERT INTO user_cooldowns (user_id, last_requested_at)
         VALUES (?, ?)
         ON CONFLICT(user_id) DO UPDATE SET last_requested_at = excluded.last_requested_at`,
        requesterId,
        now,
      );

      const state = this.buildPublicState();
      this.broadcast({ type: 'state', state });
      return json(state, 201);
    }

    const reqIdMatch = path.match(/^\/requests\/(\d+)$/);
    if (reqIdMatch && request.method === 'DELETE') {
      const id = Number(reqIdMatch[1]);
      const rows = this.sql.exec('SELECT * FROM queue WHERE id = ?', id).toArray();
      if (rows.length === 0) {
        return json({ error: 'Request not found.' }, 404);
      }

      const item = rows[0];
      const isHost = this.hasValidSecret(request, url);
      const requesterId = url.searchParams.get('requesterId') || '';

      if (!isHost) {
        if (!requesterId || requesterId !== item.requester_id || item.status !== 'queued') {
          return json({ error: 'You can only remove your own pending requests.' }, 403);
        }
      }

      this.sql.exec('DELETE FROM queue WHERE id = ?', id);
      const state = this.buildPublicState();
      this.broadcast({ type: 'state', state });
      return json(state);
    }

    const playedMatch = path.match(/^\/requests\/(\d+)\/played$/);
    if (playedMatch && request.method === 'POST') {
      if (!this.hasValidSecret(request, url)) {
        return json({ error: 'Unauthorized: invalid room secret.' }, 401);
      }

      const id = Number(playedMatch[1]);
      const rows = this.sql.exec('SELECT * FROM queue WHERE id = ?', id).toArray();
      if (rows.length === 0) {
        return json({ error: 'Request not found.' }, 404);
      }

      let body = {};
      try {
        body = await request.json();
      } catch {
        // Empty body defaults to marking as played
      }
      const isPlayed = body.played !== false;
      const status = isPlayed ? 'played' : 'queued';
      const playedAt = isPlayed ? Date.now() : null;

      this.sql.exec('UPDATE queue SET status = ?, played_at = ? WHERE id = ?', status, playedAt, id);
      const state = this.buildPublicState();
      this.broadcast({ type: 'state', state });
      return json(state);
    }

    const moveMatch = path.match(/^\/requests\/(\d+)\/move$/);
    if (moveMatch && request.method === 'POST') {
      if (!this.hasValidSecret(request, url)) {
        return json({ error: 'Unauthorized: invalid room secret.' }, 401);
      }

      const id = Number(moveMatch[1]);
      const body = await request.json();
      const direction = body?.direction;
      if (direction !== 'up' && direction !== 'down') {
        return json({ error: 'Invalid direction. Use "up" or "down".' }, 400);
      }

      const queued = this.sql
        .exec("SELECT id, position FROM queue WHERE status = 'queued' ORDER BY position ASC, id ASC")
        .toArray();
      const idx = queued.findIndex((r) => r.id === id);
      if (idx === -1) {
        return json({ error: 'Queued request not found.' }, 404);
      }

      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= queued.length) {
        return json(this.buildPublicState());
      }

      // Swap rows and re-normalize positions cleanly
      const reordered = [...queued];
      const [moved] = reordered.splice(idx, 1);
      reordered.splice(targetIdx, 0, moved);

      reordered.forEach((row, index) => {
        this.sql.exec('UPDATE queue SET position = ? WHERE id = ?', index + 1, row.id);
      });

      const state = this.buildPublicState();
      this.broadcast({ type: 'state', state });
      return json(state);
    }

    if ((path === '/close' || path === '/') && request.method === 'DELETE') {
      if (!this.hasValidSecret(request, url)) {
        return json({ error: 'Unauthorized: invalid room secret.' }, 401);
      }
      await this.closeRoom('closed_by_host');
      return json({ ok: true });
    }

    return json({ error: 'Not found.' }, 404);
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== 'string') return;
    if (message === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      return;
    }

    try {
      const parsed = JSON.parse(message);
      if (parsed?.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      }
    } catch {
      // Ignore malformed messages.
    }
  }

  async webSocketClose(ws) {
    const attachment = ws.deserializeAttachment();
    if (attachment?.role === 'mod') {
      const meta = this.getMeta();
      if (this.isActive(meta) && this.countModSockets() === 0) {
        await this.scheduleNextAlarm(meta.expires_at, Date.now() + MOD_DISCONNECT_GRACE_MS);
        this.broadcastState();
      }
    }
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }
}
