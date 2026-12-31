import { formatDuration } from './beatsaver.js';

const modBadge = document.getElementById('mod-badge');
const queueBadge = document.getElementById('queue-badge');
const authErrorCard = document.getElementById('auth-error-card');
const authErrorText = document.getElementById('auth-error-text');

const roomInfoCard = document.getElementById('room-info-card');
const roomCodeDisplay = document.getElementById('room-code-display');
const copyCodeButton = document.getElementById('copy-code-button');
const toggleQueueButton = document.getElementById('toggle-queue-button');
const closeRoomButton = document.getElementById('close-room-button');

const settingsForm = document.getElementById('settings-form');
const cooldownInput = document.getElementById('cooldown-input');
const maxUserInput = document.getElementById('max-user-input');
const saveSettingsButton = document.getElementById('save-settings-button');
const modNoodle = document.getElementById('mod-noodle');
const modChroma = document.getElementById('mod-chroma');
const modMe = document.getElementById('mod-me');
const modCinema = document.getElementById('mod-cinema');
const saveModsButton = document.getElementById('save-mods-button');
const manageStatus = document.getElementById('manage-status');

const queueCard = document.getElementById('queue-card');
const queueCount = document.getElementById('queue-count');
const queueList = document.getElementById('queue-list');

let roomKey = '';
let roomSecret = '';
let roomState = null;
let socket = null;
let reconnectTimer = null;

function setBanner(message, tone = '') {
  manageStatus.textContent = message;
  manageStatus.classList.remove('is-error', 'is-ok');
  if (tone === 'error') manageStatus.classList.add('is-error');
  if (tone === 'ok') manageStatus.classList.add('is-ok');
}

function parseCredentials() {
  const params = new URLSearchParams(window.location.search);
  let key = params.get('key') || '';
  let secret = params.get('secret') || '';

  // Support combined format: ?secret=KEY+SECRET or ?secret=KEY.SECRET or ?secret=KEY:SECRET
  if (!key && secret) {
    const match = secret.trim().match(/^([A-Za-z0-9]{4,16})[ .:+_-](.+)$/);
    if (match) {
      key = match[1];
      secret = match[2];
    }
  }

  return {
    key: key.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''),
    secret: secret.trim(),
  };
}

function wsUrl(path) {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path}`;
}

function authHeaders(extra = {}) {
  return {
    'X-Room-Secret': roomSecret,
    ...extra,
  };
}

function showFatalError(message) {
  authErrorCard.classList.remove('hidden');
  authErrorText.textContent = message;
  roomInfoCard.classList.add('hidden');
  queueCard.classList.add('hidden');
  queueBadge.textContent = 'Unavailable';
  queueBadge.className = 'badge badge-danger';
}

function renderState() {
  if (!roomState) return;

  roomCodeDisplay.textContent = roomState.roomKey;

  if (roomState.modConnected) {
    modBadge.textContent = 'Beat Saber: connected';
    modBadge.className = 'badge badge-ok';
  } else {
    modBadge.textContent = 'Beat Saber: waiting';
    modBadge.className = 'badge';
  }

  if (roomState.closed) {
    queueBadge.textContent = 'Ended';
    queueBadge.className = 'badge badge-danger';
    toggleQueueButton.disabled = true;
    closeRoomButton.disabled = true;
  } else if (roomState.open) {
    queueBadge.textContent = 'Queue Open';
    queueBadge.className = 'badge badge-ok';
    toggleQueueButton.textContent = 'Close Queue';
    toggleQueueButton.disabled = false;
  } else {
    queueBadge.textContent = 'Queue Closed';
    queueBadge.className = 'badge badge-warn';
    toggleQueueButton.textContent = 'Open Queue';
    toggleQueueButton.disabled = false;
  }

  if (document.activeElement !== cooldownInput) {
    cooldownInput.value = String(roomState.cooldownSeconds ?? 0);
  }
  if (document.activeElement !== maxUserInput) {
    maxUserInput.value = String(roomState.maxPerUser ?? 0);
  }

  if (roomState.clientMods) {
    modNoodle.checked = Boolean(roomState.clientMods.noodle);
    modChroma.checked = Boolean(roomState.clientMods.chroma);
    modMe.checked = Boolean(roomState.clientMods.mappingExtensions);
    modCinema.checked = Boolean(roomState.clientMods.cinema);
  }

  renderQueue();
}

function renderQueue() {
  queueList.textContent = '';
  const items = roomState?.queue ?? [];
  const queuedItems = items.filter((i) => i.status === 'queued');
  const playedItems = items.filter((i) => i.status === 'played');

  queueCount.textContent = `${queuedItems.length} queued · ${playedItems.length} played`;

  if (items.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty-state';
    empty.textContent = 'No songs in the queue yet. Share the room code with your Discord group.';
    queueList.append(empty);
    return;
  }

  queuedItems.forEach((item, index) => {
    const li = document.createElement('li');
    li.className = 'list-item';

    const main = document.createElement('div');
    main.className = 'item-main';

    const title = document.createElement('div');
    title.className = 'item-title';
    title.textContent = `${index + 1}. ${item.title}`;

    const meta = document.createElement('div');
    meta.className = 'item-meta';
    meta.textContent = `!bsr ${item.bsrKey} · ${item.mapper} · ${formatDuration(item.duration)} · by ${item.requesterName}`;
    main.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'item-actions';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'btn-secondary btn-small';
    upBtn.textContent = 'Up';
    upBtn.disabled = index === 0;
    upBtn.addEventListener('click', () => moveItem(item.id, 'up', upBtn));

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'btn-secondary btn-small';
    downBtn.textContent = 'Down';
    downBtn.disabled = index === queuedItems.length - 1;
    downBtn.addEventListener('click', () => moveItem(item.id, 'down', downBtn));

    const playedBtn = document.createElement('button');
    playedBtn.type = 'button';
    playedBtn.className = 'btn-secondary btn-small';
    playedBtn.textContent = 'Mark Played';
    playedBtn.addEventListener('click', () => setPlayed(item.id, true, playedBtn));

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn-danger btn-small';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', () => removeItem(item.id, removeBtn));

    actions.append(upBtn, downBtn, playedBtn, removeBtn);
    li.append(main, actions);
    queueList.append(li);
  });

  playedItems.forEach((item) => {
    const li = document.createElement('li');
    li.className = 'list-item is-played';

    const main = document.createElement('div');
    main.className = 'item-main';

    const title = document.createElement('div');
    title.className = 'item-title';
    title.textContent = item.title;

    const meta = document.createElement('div');
    meta.className = 'item-meta';
    meta.textContent = `Played · !bsr ${item.bsrKey} · ${item.mapper} · by ${item.requesterName}`;
    main.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'item-actions';

    const requeueBtn = document.createElement('button');
    requeueBtn.type = 'button';
    requeueBtn.className = 'btn-secondary btn-small';
    requeueBtn.textContent = 'Requeue';
    requeueBtn.addEventListener('click', () => setPlayed(item.id, false, requeueBtn));

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn-danger btn-small';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', () => removeItem(item.id, removeBtn));

    actions.append(requeueBtn, removeBtn);
    li.append(main, actions);
    queueList.append(li);
  });
}

async function moveItem(id, direction, btn) {
  btn.disabled = true;
  try {
    const res = await fetch(
      `/api/rooms/${encodeURIComponent(roomKey)}/requests/${id}/move`,
      {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ direction }),
      },
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `Move failed (${res.status})`);
    roomState = data;
    renderState();
  } catch (err) {
    setBanner(err.message, 'error');
    btn.disabled = false;
  }
}

async function setPlayed(id, played, btn) {
  btn.disabled = true;
  try {
    const res = await fetch(
      `/api/rooms/${encodeURIComponent(roomKey)}/requests/${id}/played`,
      {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ played }),
      },
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `Update failed (${res.status})`);
    roomState = data;
    renderState();
  } catch (err) {
    setBanner(err.message, 'error');
    btn.disabled = false;
  }
}

async function removeItem(id, btn) {
  btn.disabled = true;
  try {
    const res = await fetch(
      `/api/rooms/${encodeURIComponent(roomKey)}/requests/${id}`,
      {
        method: 'DELETE',
        headers: authHeaders(),
      },
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `Remove failed (${res.status})`);
    roomState = data;
    renderState();
  } catch (err) {
    setBanner(err.message, 'error');
    btn.disabled = false;
  }
}

function connectSocket() {
  if (socket) {
    socket.close();
    socket = null;
  }
  clearTimeout(reconnectTimer);

  const ws = new WebSocket(
    wsUrl(`/api/rooms/${encodeURIComponent(roomKey)}/ws?role=host&secret=${encodeURIComponent(roomSecret)}`),
  );
  socket = ws;

  ws.addEventListener('message', (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'state' && msg.state) {
        roomState = msg.state;
        renderState();
      } else if (msg.type === 'room_closed') {
        showFatalError(
          `This room has ended (${msg.reason === 'expired' ? 'expired' : 'closed'}). Restart Beat Saber to create a new room.`,
        );
      }
    } catch {
      // Ignore malformed messages.
    }
  });

  ws.addEventListener('close', () => {
    if (socket === ws && roomState && !roomState.closed) {
      reconnectTimer = setTimeout(connectSocket, 2500);
    }
  });
}

copyCodeButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(roomKey);
    setBanner(`Copied room code ${roomKey}.`, 'ok');
  } catch {
    setBanner(`Room code: ${roomKey}`);
  }
});

toggleQueueButton.addEventListener('click', async () => {
  if (!roomState) return;
  toggleQueueButton.disabled = true;
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomKey)}/settings`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ open: !roomState.open }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'Could not toggle queue.');
    roomState = data;
    renderState();
    setBanner(roomState.open ? 'Queue opened.' : 'Queue closed.', 'ok');
  } catch (err) {
    setBanner(err.message, 'error');
  } finally {
    toggleQueueButton.disabled = false;
  }
});

settingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  saveSettingsButton.disabled = true;
  try {
    const cooldownSeconds = Number(cooldownInput.value) || 0;
    const maxPerUser = Number(maxUserInput.value) || 0;
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomKey)}/settings`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ cooldownSeconds, maxPerUser }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'Could not save limits.');
    roomState = data;
    renderState();
    setBanner('Queue limits saved.', 'ok');
  } catch (err) {
    setBanner(err.message, 'error');
  } finally {
    saveSettingsButton.disabled = false;
  }
});

saveModsButton.addEventListener('click', async () => {
  saveModsButton.disabled = true;
  try {
    const mods = {
      noodle: modNoodle.checked,
      chroma: modChroma.checked,
      mappingExtensions: modMe.checked,
      cinema: modCinema.checked,
    };
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomKey)}/settings`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ mods }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'Could not sync mods.');
    roomState = data;
    renderState();
    setBanner('Synced installed mods.', 'ok');
  } catch (err) {
    setBanner(err.message, 'error');
  } finally {
    saveModsButton.disabled = false;
  }
});

closeRoomButton.addEventListener('click', async () => {
  closeRoomButton.disabled = true;
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomKey)}/close`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data?.error || 'Failed to close room.');
    }
    showFatalError('Session ended. Restart Beat Saber to start a new queue.');
  } catch (err) {
    setBanner(err.message, 'error');
    closeRoomButton.disabled = false;
  }
});

async function start() {
  const creds = parseCredentials();
  roomKey = creds.key;
  roomSecret = creds.secret;

  if (!roomKey || !roomSecret) {
    showFatalError('Missing room key or secret in the URL. Open the /manage link provided by Beat Saber.');
    return;
  }

  try {
    const res = await fetch(
      `/api/rooms/${encodeURIComponent(roomKey)}/verify`,
      { headers: authHeaders() },
    );
    const data = await res.json();
    if (!res.ok) {
      showFatalError(data?.error || 'Invalid or expired room link.');
      return;
    }

    roomState = data.state;
    roomInfoCard.classList.remove('hidden');
    queueCard.classList.remove('hidden');
    renderState();
    connectSocket();
  } catch (err) {
    showFatalError(`Could not connect to server: ${err.message}`);
  }
}

start();
