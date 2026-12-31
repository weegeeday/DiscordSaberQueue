export { RoomDurableObject } from './room.js';
export { InstanceDurableObject } from './instance.js';

const ROOM_KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Avoids 0/O/1/I

function generateRoomKey(length = 8) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let key = '';
  for (let i = 0; i < length; i++) {
    key += ROOM_KEY_ALPHABET[bytes[i] % ROOM_KEY_ALPHABET.length];
  }
  return key;
}

function generateSecret(byteLength = 24) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) {
    out += b.toString(16).padStart(2, '0');
  }
  return out;
}

function normalizeRoomKey(raw) {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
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

function forwardToDo(stub, request, newPath) {
  const url = new URL(request.url);
  url.pathname = newPath;
  const forwarded = new Request(url.toString(), request);
  return stub.fetch(forwarded);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    // Discord OAuth2 token exchange
    if (url.pathname === '/api/token') {
      if (request.method !== 'POST') {
        return json({ error: 'Method not allowed.' }, 405);
      }
      return handleTokenExchange(request, env);
    }

    // Create a new Beat Saber request room (called by Beat Saber mod on startup)
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      return handleCreateRoom(request, env, url);
    }

    // Room routes: /api/rooms/:key/...
    const roomMatch = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)(\/.*)?$/);
    if (roomMatch) {
      const roomKey = normalizeRoomKey(roomMatch[1]);
      if (!roomKey) return json({ error: 'Invalid room key.' }, 400);
      const subPath = roomMatch[2] || '/state';
      const id = env.ROOMS.idFromName(roomKey);
      const stub = env.ROOMS.get(id);
      return forwardToDo(stub, request, subPath);
    }

    // Discord Activity instance routes: /api/instances/:instanceId/...
    const instanceMatch = url.pathname.match(/^\/api\/instances\/([^/]+)(\/.*)?$/);
    if (instanceMatch) {
      const instanceId = decodeURIComponent(instanceMatch[1]);
      if (!instanceId) return json({ error: 'Invalid instanceId.' }, 400);
      const subPath = instanceMatch[2] || '/state';
      const id = env.INSTANCES.idFromName(instanceId);
      const stub = env.INSTANCES.get(id);
      return forwardToDo(stub, request, subPath);
    }

    // Clean URLs for static pages
    if (url.pathname === '/manage' || url.pathname === '/manage/') {
      const assetUrl = new URL('/manage.html', url.origin);
      return env.ASSETS.fetch(new Request(assetUrl.toString(), request));
    }

    if (url.pathname === '/privacy' || url.pathname === '/privacy/') {
      const assetUrl = new URL('/privacy.html', url.origin);
      return env.ASSETS.fetch(new Request(assetUrl.toString(), request));
    }

    if (url.pathname === '/tos' || url.pathname === '/tos/') {
      const assetUrl = new URL('/tos.html', url.origin);
      return env.ASSETS.fetch(new Request(assetUrl.toString(), request));
    }

    return env.ASSETS.fetch(request);
  },
};

async function handleCreateRoom(request, env, url) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const roomKey = generateRoomKey(8);
    const secret = generateSecret(24);
    const id = env.ROOMS.idFromName(roomKey);
    const stub = env.ROOMS.get(id);

    const initResp = await stub.fetch('https://internal/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomKey, secret }),
    });

    if (initResp.status === 409) {
      continue;
    }

    const data = await initResp.json();
    if (!initResp.ok) {
      return json(data, initResp.status);
    }

    const manageUrl = `${url.origin}/manage?key=${encodeURIComponent(roomKey)}&secret=${encodeURIComponent(secret)}`;
    return json(
      {
        key: roomKey,
        secret,
        manageUrl,
        expiresAt: data.state?.expiresAt ?? null,
      },
      201,
    );
  }

  return json({ error: 'Could not allocate a unique room key. Please retry.' }, 503);
}

async function handleTokenExchange(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }

  const code = body?.code;
  if (!code || typeof code !== 'string') {
    return json({ error: 'Missing OAuth code.' }, 400);
  }

  const clientId = env.VITE_DISCORD_CLIENT_ID;
  const clientSecret = env.DISCORD_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    return json(
      { error: 'Worker is missing VITE_DISCORD_CLIENT_ID or DISCORD_CLIENT_SECRET.' },
      500,
    );
  }

  try {
    const response = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
      }),
    });

    const data = await response.json();
    if (!response.ok || !data.access_token) {
      return json(
        { error: 'Failed to exchange Discord OAuth code.', details: data },
        response.status || 500,
      );
    }

    return json({ access_token: data.access_token });
  } catch (err) {
    console.error('OAuth token exchange error:', err);
    return json({ error: 'Internal server error during token exchange.' }, 500);
  }
}
