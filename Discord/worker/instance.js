import { DurableObject } from 'cloudflare:workers';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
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

export class InstanceDurableObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS binding (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        room_key TEXT,
        linked_by TEXT,
        updated_at INTEGER
      );
    `);
  }

  getBinding() {
    const rows = this.sql.exec('SELECT * FROM binding WHERE id = 1').toArray();
    const row = rows[0];
    return {
      roomKey: row?.room_key ?? null,
      linkedBy: row?.linked_by ?? null,
      updatedAt: row?.updated_at ?? null,
    };
  }

  broadcast(payload) {
    const message = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(message);
      } catch {
        // Ignore closed sockets.
      }
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (path === '/ws' && request.headers.get('Upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ type: 'instance', ...this.getBinding() }));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (path === '/state' && request.method === 'GET') {
      return json(this.getBinding());
    }

    if (path === '/link' && request.method === 'POST') {
      const body = await request.json();
      const roomKey = body?.roomKey
        ? String(body.roomKey).trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)
        : null;
      const linkedBy = body?.linkedBy ? String(body.linkedBy).trim().slice(0, 64) : null;
      const updatedAt = Date.now();

      this.sql.exec('DELETE FROM binding');
      this.sql.exec(
        'INSERT INTO binding (id, room_key, linked_by, updated_at) VALUES (1, ?, ?, ?)',
        roomKey,
        linkedBy,
        updatedAt,
      );

      const binding = this.getBinding();
      this.broadcast({ type: 'instance', ...binding });
      return json(binding);
    }

    if (path === '/link' && request.method === 'DELETE') {
      this.sql.exec('DELETE FROM binding');
      const binding = this.getBinding();
      this.broadcast({ type: 'instance', ...binding });
      return json(binding);
    }

    return json({ error: 'Not found.' }, 404);
  }

  async webSocketMessage(ws, message) {
    if (message === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
    }
  }
}
