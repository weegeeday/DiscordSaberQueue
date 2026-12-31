import { DiscordSDK } from '@discord/embedded-app-sdk';
import {
  extractBsrKey,
  formatDuration,
  getMissingMods,
  lookupMapByKey,
  MOD_LABELS,
  searchMaps,
} from './beatsaver.js';

const CLIENT_ID = import.meta.env.VITE_DISCORD_CLIENT_ID || '1588004435915702274';
const PLAYED_SONG_COOLDOWN_MS = 30 * 60 * 1000;

const landingPage = document.getElementById('landing-page');
const activityShell = document.getElementById('activity-shell');

const userBadge = document.getElementById('user-badge');
const queueBadge = document.getElementById('queue-badge');
const roomForm = document.getElementById('room-form');
const roomCodeInput = document.getElementById('room-code-input');
const linkButton = document.getElementById('link-button');
const unlinkButton = document.getElementById('unlink-button');
const roomStatus = document.getElementById('room-status');
const roomRules = document.getElementById('room-rules');

const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('search-input');
const sortSelect = document.getElementById('sort-select');
const searchButton = document.getElementById('search-button');
const minNpsInput = document.getElementById('min-nps-input');
const maxNpsInput = document.getElementById('max-nps-input');
const filterPills = Array.from(document.querySelectorAll('.pill[data-filter]'));
const requestStatus = document.getElementById('request-status');
const songsGrid = document.getElementById('songs-grid');
const songsPane = document.querySelector('.songs-pane');
const gridLoader = document.getElementById('grid-loader');
const gridError = document.getElementById('grid-error');
const gridErrorText = document.getElementById('grid-error-text');
const gridRetryButton = document.getElementById('grid-retry-button');

const queueCount = document.getElementById('queue-count');
const queueList = document.getElementById('queue-list');
const mobileQueueCount = document.getElementById('mobile-queue-count');
const mobileTabs = Array.from(document.querySelectorAll('.mobile-tab[data-tab]'));

const songModal = document.getElementById('song-modal');
const modalCover = document.getElementById('modal-cover');
const modalPreviewBtn = document.getElementById('modal-preview-btn');
const modalTitle = document.getElementById('modal-title');
const modalMapper = document.getElementById('modal-mapper');
const modalStats = document.getElementById('modal-stats');
const modalBadges = document.getElementById('modal-badges');
const modalRequestBtn = document.getElementById('modal-request-btn');
const modalBsLink = document.getElementById('modal-bs-link');
const modalCloseBtn = document.getElementById('modal-close-btn');
const modalDiffs = document.getElementById('modal-diffs');
const modalDescription = document.getElementById('modal-description');

let currentUser = null;
let instanceId = null;
let activeRoomKey = null;
let roomState = null;

let loadedMaps = [];
let currentPage = 0;
let lastQuery = '';
let isDirectKeyLookup = false;
let hasMoreMaps = false;
let isLoadingMaps = false;
let lastFailedAppend = false;
let scrollObserver = null;
let modalMap = null;

const filters = {
  ranked: false,
  curated: false,
  verified: false,
  chroma: false,
  noodle: false,
};

const previewAudio = new Audio();
previewAudio.preload = 'none';
let playingKey = null;

let instanceSocket = null;
let roomSocket = null;
let roomReconnectTimer = null;
let instanceReconnectTimer = null;

function setBanner(el, message, tone = '') {
  el.textContent = message;
  el.classList.remove('is-error', 'is-ok');
  if (tone === 'error') el.classList.add('is-error');
  if (tone === 'ok') el.classList.add('is-ok');
}

function wsUrl(path) {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path}`;
}

function normalizeRoomCode(raw) {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/* ---------- Audio Preview ---------- */

function stopPreview() {
  previewAudio.pause();
  previewAudio.removeAttribute('src');
  playingKey = null;
  updatePreviewButtons();
}

function togglePreview(map) {
  if (!map?.previewSrc) {
    setBanner(requestStatus, 'No audio preview available for this map.', 'error');
    return;
  }

  if (playingKey === map.bsrKey && !previewAudio.paused) {
    stopPreview();
    return;
  }

  previewAudio.src = map.previewSrc;
  playingKey = map.bsrKey;
  updatePreviewButtons();

  previewAudio.play().catch((err) => {
    console.warn('Preview playback failed:', err);
    setBanner(requestStatus, 'Could not play audio preview (check /beatsaver-cdn URL mapping).', 'error');
    playingKey = null;
    updatePreviewButtons();
  });
}

function updatePreviewButtons() {
  const buttons = document.querySelectorAll('.preview-btn[data-bsr-key]');
  for (const btn of buttons) {
    const isPlaying = btn.dataset.bsrKey === playingKey && !previewAudio.paused;
    btn.textContent = isPlaying ? '❚❚' : '▶';
    btn.classList.toggle('is-playing', isPlaying);
    btn.setAttribute('aria-label', isPlaying ? 'Pause audio preview' : 'Play audio preview');
  }

  if (modalMap) {
    const isModalPlaying = modalMap.bsrKey === playingKey && !previewAudio.paused;
    modalPreviewBtn.textContent = isModalPlaying ? '❚❚' : '▶';
    modalPreviewBtn.classList.toggle('is-playing', isModalPlaying);
    modalPreviewBtn.setAttribute('aria-label', isModalPlaying ? 'Pause audio preview' : 'Play audio preview');
  }
}

previewAudio.addEventListener('play', () => {
  updatePreviewButtons();
});

previewAudio.addEventListener('playing', () => {
  updatePreviewButtons();
});

previewAudio.addEventListener('ended', () => {
  playingKey = null;
  updatePreviewButtons();
});

previewAudio.addEventListener('pause', () => {
  updatePreviewButtons();
});

/* ---------- Discord Auth & Sockets ---------- */

async function initAuth() {
  try {
    userBadge.textContent = 'Connecting...';
    const discordSdk = new DiscordSDK(CLIENT_ID);
    await discordSdk.ready();

    instanceId = discordSdk.instanceId || 'default-instance';

    userBadge.textContent = 'Authorizing...';
    const { code } = await discordSdk.commands.authorize({
      client_id: CLIENT_ID,
      response_type: 'code',
      state: '',
      prompt: 'none',
      scope: ['identify'],
    });

    const tokenResp = await fetch('/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });

    if (!tokenResp.ok) {
      throw new Error(`Token exchange failed (${tokenResp.status})`);
    }

    const { access_token } = await tokenResp.json();
    const auth = await discordSdk.commands.authenticate({ access_token });
    if (!auth?.user) {
      throw new Error('Discord returned no user info.');
    }

    currentUser = {
      id: auth.user.id,
      name: auth.user.global_name || auth.user.username,
    };
    userBadge.textContent = currentUser.name;
    return true;
  } catch (err) {
    console.error('Discord init failed:', err);
    userBadge.textContent = 'Auth error';
    setBanner(roomStatus, `Discord error: ${err?.message || String(err)}`, 'error');
    return false;
  }
}

function connectInstanceSocket() {
  if (instanceSocket) {
    instanceSocket.close();
    instanceSocket = null;
  }
  clearTimeout(instanceReconnectTimer);

  const socket = new WebSocket(wsUrl(`/api/instances/${encodeURIComponent(instanceId)}/ws`));
  instanceSocket = socket;

  socket.addEventListener('message', (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'instance') {
        const nextKey = msg.roomKey ? normalizeRoomCode(msg.roomKey) : null;
        if (nextKey !== activeRoomKey) {
          applyActiveRoomKey(nextKey, msg.linkedBy);
        }
      }
    } catch {
      // Ignore malformed messages.
    }
  });

  socket.addEventListener('close', () => {
    if (instanceSocket === socket) {
      instanceReconnectTimer = setTimeout(connectInstanceSocket, 2500);
    }
  });
}

function applyActiveRoomKey(roomKey, linkedBy = null) {
  activeRoomKey = roomKey;
  roomState = null;

  if (roomSocket) {
    roomSocket.close();
    roomSocket = null;
  }
  clearTimeout(roomReconnectTimer);

  if (!roomKey) {
    roomCodeInput.value = '';
    unlinkButton.classList.add('hidden');
    queueBadge.classList.add('hidden');
    roomRules.textContent = '';
    setBanner(roomStatus, 'Enter the 8-char room code from Beat Saber.');
    renderQueue();
    renderSongsGrid();
    updateModalRequestButton();
    return;
  }

  roomCodeInput.value = roomKey;
  unlinkButton.classList.remove('hidden');
  queueBadge.classList.remove('hidden');
  setBanner(
    roomStatus,
    linkedBy ? `Synced (${linkedBy})` : `Synced to ${roomKey}`,
    'ok',
  );

  connectRoomSocket(roomKey);
  renderSongsGrid();
  updateModalRequestButton();
}

function connectRoomSocket(roomKey) {
  if (roomSocket) {
    roomSocket.close();
    roomSocket = null;
  }
  clearTimeout(roomReconnectTimer);

  const socket = new WebSocket(wsUrl(`/api/rooms/${encodeURIComponent(roomKey)}/ws`));
  roomSocket = socket;

  socket.addEventListener('message', (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'state' && msg.state) {
        roomState = msg.state;
        renderRoomState();
      } else if (msg.type === 'room_closed') {
        roomState = null;
        setBanner(
          roomStatus,
          `Room ${roomKey} ended (${msg.reason === 'expired' ? 'expired' : 'closed'}).`,
          'error',
        );
        renderRoomState();
      }
    } catch {
      // Ignore malformed messages.
    }
  });

  socket.addEventListener('close', () => {
    if (roomSocket === socket && activeRoomKey === roomKey && !roomState?.closed) {
      roomReconnectTimer = setTimeout(() => connectRoomSocket(roomKey), 2500);
    }
  });
}

function getQueuedKeySet() {
  const keys = new Set();
  if (!roomState?.queue) return keys;
  for (const item of roomState.queue) {
    if (item.status === 'queued') {
      keys.add(String(item.bsrKey).toLowerCase());
    }
  }
  return keys;
}

function getRecentlyPlayedRemainingMin(bsrKey) {
  if (!roomState?.queue) return 0;
  const now = Date.now();
  let latestPlayedAt = 0;
  for (const item of roomState.queue) {
    if (
      item.status === 'played' &&
      String(item.bsrKey).toLowerCase() === bsrKey &&
      item.playedAt &&
      item.playedAt > latestPlayedAt
    ) {
      latestPlayedAt = item.playedAt;
    }
  }
  if (!latestPlayedAt) return 0;
  const remainingMs = PLAYED_SONG_COOLDOWN_MS - (now - latestPlayedAt);
  return remainingMs > 0 ? Math.ceil(remainingMs / 60000) : 0;
}

function getRequestButtonState(map) {
  if (!activeRoomKey) return { label: 'Join Room', disabled: true };
  if (!roomState || roomState.closed) return { label: 'Offline', disabled: true };
  if (getQueuedKeySet().has(map.bsrKey)) return { label: 'In Queue', disabled: true };
  const playedMin = getRecentlyPlayedRemainingMin(map.bsrKey);
  if (playedMin > 0) {
    return {
      label: `Cooldown (${playedMin}m)`,
      disabled: true,
      title: `Played recently: available again in ${playedMin} min.`,
    };
  }
  if (!roomState.open) return { label: 'Closed', disabled: true };
  const missing = getMissingMods(map, roomState.clientMods);
  if (missing.length > 0) {
    return {
      label: `Missing ${missing.length > 1 ? 'Mods' : 'Mod'}`,
      disabled: true,
      title: `Host is missing: ${missing.map((m) => MOD_LABELS[m] || m).join(', ')}`,
    };
  }
  return { label: 'Request', disabled: false };
}

function renderRoomState() {
  if (!roomState) {
    queueBadge.textContent = 'Offline';
    queueBadge.className = 'badge badge-danger';
    roomRules.textContent = '';
    renderQueue();
    renderSongsGrid();
    updateModalRequestButton();
    return;
  }

  if (roomState.closed) {
    queueBadge.textContent = 'Ended';
    queueBadge.className = 'badge badge-danger';
  } else if (roomState.open) {
    queueBadge.textContent = 'Open';
    queueBadge.className = 'badge badge-ok';
  } else {
    queueBadge.textContent = 'Closed';
    queueBadge.className = 'badge badge-warn';
  }

  const ruleParts = [];
  if (roomState.cooldownSeconds > 0) ruleParts.push(`${roomState.cooldownSeconds}s cooldown`);
  if (roomState.maxPerUser > 0) ruleParts.push(`max ${roomState.maxPerUser}/user`);
  roomRules.textContent = ruleParts.join(' · ');

  renderQueue();
  renderSongsGrid();
  updateModalRequestButton();
}

/* ---------- Songs Grid & Modal ---------- */

function renderSongsGrid() {
  songsGrid.textContent = '';

  if (loadedMaps.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.style.gridColumn = '1 / -1';
    empty.textContent = isLoadingMaps ? 'Loading BeatSaver maps...' : 'No BeatSaver maps found.';
    songsGrid.append(empty);
    return;
  }

  for (const map of loadedMaps) {
    const card = document.createElement('article');
    card.className = 'song-card';

    const coverWrap = document.createElement('div');
    coverWrap.className = 'song-cover-wrap';

    const coverBtn = document.createElement('button');
    coverBtn.type = 'button';
    coverBtn.className = 'song-details-btn song-cover-btn';
    coverBtn.setAttribute('aria-label', `View details for ${map.title} by ${map.mapper}`);
    coverBtn.addEventListener('click', () => openModal(map));

    if (map.coverSrc) {
      const img = document.createElement('img');
      img.className = `song-cover${map.nsfw ? ' is-nsfw' : ''}`;
      img.src = map.coverSrc;
      img.alt = '';
      img.loading = 'lazy';
      img.addEventListener('error', () => {
        img.remove();
      });
      coverBtn.append(img);
    }

    coverWrap.append(coverBtn);

    if (map.previewSrc) {
      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'preview-btn';
      playBtn.dataset.bsrKey = map.bsrKey;
      const isPlaying = playingKey === map.bsrKey && !previewAudio.paused;
      playBtn.textContent = isPlaying ? '❚❚' : '▶';
      playBtn.classList.toggle('is-playing', isPlaying);
      playBtn.setAttribute('aria-label', isPlaying ? 'Pause audio preview' : 'Play audio preview');
      playBtn.addEventListener('click', () => togglePreview(map));
      coverWrap.append(playBtn);
    }

    const body = document.createElement('div');
    body.className = 'song-body';

    const titleBtn = document.createElement('button');
    titleBtn.type = 'button';
    titleBtn.className = 'song-details-btn song-title-btn';
    titleBtn.addEventListener('click', () => openModal(map));

    const title = document.createElement('div');
    title.className = 'song-title';
    title.textContent = map.title;

    const mapper = document.createElement('div');
    mapper.className = 'song-mapper';
    mapper.textContent = map.mapper;

    titleBtn.append(title, mapper);

    const meta = document.createElement('div');
    meta.className = 'song-meta mono';
    meta.textContent = `!bsr ${map.bsrKey} · ${formatDuration(map.duration)}${map.bpm ? ` · ${Math.round(map.bpm)}bpm` : ''}`;

    const modTags = document.createElement('div');
    modTags.className = 'mod-tags';
    const missingSet = new Set(getMissingMods(map, roomState?.clientMods));
    for (const [key, short] of [
      ['noodle', 'NE'],
      ['chroma', 'Chroma'],
      ['mappingExtensions', 'ME'],
      ['cinema', 'Cinema'],
    ]) {
      if (map.usesMods?.[key]) {
        const tag = document.createElement('span');
        tag.className = `mod-tag${missingSet.has(key) ? ' is-missing' : ''}`;
        tag.textContent = short;
        modTags.append(tag);
      }
    }

    const reqState = getRequestButtonState(map);
    const reqBtn = document.createElement('button');
    reqBtn.type = 'button';
    reqBtn.className = 'song-request-btn';
    reqBtn.textContent = reqState.label;
    reqBtn.disabled = reqState.disabled;
    if (reqState.title) reqBtn.title = reqState.title;
    reqBtn.addEventListener('click', () => submitSongRequest(map, reqBtn));

    body.append(titleBtn, meta);
    if (modTags.childElementCount > 0) body.append(modTags);
    body.append(reqBtn);
    card.append(coverWrap, body);

    songsGrid.append(card);
  }

  observeSecondToLastCard();
}

function observeSecondToLastCard() {
  if (scrollObserver) {
    scrollObserver.disconnect();
    scrollObserver = null;
  }

  if (!hasMoreMaps || isDirectKeyLookup || isLoadingMaps) return;

  const cards = songsGrid.querySelectorAll('.song-card');
  if (cards.length < 2) return;

  // Trigger silent prefetch when the user scrolls to the card before the last
  const target = cards[cards.length - 2];
  const paneScrollable = window.getComputedStyle(songsPane).overflowY === 'auto';

  scrollObserver = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        scrollObserver?.disconnect();
        scrollObserver = null;
        loadMaps({ append: true });
      }
    },
    {
      root: paneScrollable ? songsPane : null,
      rootMargin: '200px 0px',
    },
  );
  scrollObserver.observe(target);
}

function updateModalRequestButton() {
  if (!modalMap) return;
  const reqState = getRequestButtonState(modalMap);
  modalRequestBtn.textContent = reqState.label;
  modalRequestBtn.disabled = reqState.disabled;
  modalRequestBtn.title = reqState.title || '';
}

function openModal(map) {
  modalMap = map;
  modalTitle.textContent = map.title;
  modalMapper.textContent = `Mapped by ${map.mapper} · !bsr ${map.bsrKey}`;
  const pct = map.score ? `${Math.round(map.score * 100)}%` : 'N/A';
  modalStats.textContent = `${formatDuration(map.duration)} · ${Math.round(map.bpm)} BPM · ▲ ${map.upvotes}  ▼ ${map.downvotes} (${pct})`;

  modalCover.src = map.coverSrc || '';
  modalCover.classList.toggle('is-nsfw', Boolean(map.nsfw));
  modalCover.classList.toggle('hidden', !map.coverSrc);
  modalPreviewBtn.classList.toggle('hidden', !map.previewSrc);

  modalBadges.textContent = '';
  for (const [flag, label] of [
    [map.ranked, 'Ranked'],
    [map.curated, 'Curated'],
    [map.verified, 'Verified Mapper'],
  ]) {
    if (flag) {
      const b = document.createElement('span');
      b.className = 'badge badge-ok';
      b.textContent = label;
      modalBadges.append(b);
    }
  }

  const missingMods = new Set(getMissingMods(map, roomState?.clientMods));
  for (const key of ['noodle', 'chroma', 'mappingExtensions', 'cinema']) {
    if (map.usesMods?.[key]) {
      const b = document.createElement('span');
      b.className = `badge${missingMods.has(key) ? ' badge-danger' : ''}`;
      b.textContent = missingMods.has(key)
        ? `Missing: ${MOD_LABELS[key]}`
        : MOD_LABELS[key];
      modalBadges.append(b);
    }
  }

  modalDiffs.textContent = '';
  for (const diff of map.diffs) {
    const chip = document.createElement('span');
    chip.className = 'diff-chip mono';
    const nps = diff.nps ? ` ${diff.nps.toFixed(1)} NPS` : '';
    chip.textContent = `${diff.characteristic !== 'Standard' ? `${diff.characteristic} ` : ''}${diff.difficulty}${nps}`;
    modalDiffs.append(chip);
  }

  modalDescription.textContent = map.description || 'No description provided.';
  modalBsLink.href = `https://beatsaver.com/maps/${encodeURIComponent(map.bsrKey)}`;
  updateModalRequestButton();
  updatePreviewButtons();

  if (typeof songModal.showModal === 'function') {
    songModal.showModal();
  }
}

modalCloseBtn.addEventListener('click', () => songModal.close());
songModal.addEventListener('click', (event) => {
  if (event.target === songModal) songModal.close();
});
modalPreviewBtn.addEventListener('click', () => {
  if (modalMap) togglePreview(modalMap);
});
modalRequestBtn.addEventListener('click', () => {
  if (modalMap) submitSongRequest(modalMap, modalRequestBtn);
});

/* ---------- Queue ---------- */

function renderQueue() {
  queueList.textContent = '';
  const items = roomState?.queue ?? [];
  const queuedItems = items.filter((i) => i.status === 'queued');
  const playedItems = items.filter((i) => i.status === 'played');

  queueCount.textContent = `${queuedItems.length} queued`;
  if (mobileQueueCount) {
    mobileQueueCount.textContent = String(queuedItems.length);
  }

  if (!activeRoomKey) {
    const empty = document.createElement('li');
    empty.className = 'empty-state';
    empty.textContent = 'Join a room key above to see the live queue.';
    queueList.append(empty);
    return;
  }

  if (items.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty-state';
    empty.textContent = 'No songs requested yet.';
    queueList.append(empty);
    return;
  }

  for (const item of [...queuedItems, ...playedItems]) {
    const li = document.createElement('li');
    li.className = `queue-item${item.status === 'played' ? ' is-played' : ''}`;

    const top = document.createElement('div');
    top.className = 'queue-item-top';

    const title = document.createElement('div');
    title.className = 'queue-item-title';
    title.textContent = item.title;
    top.append(title);

    if (item.status === 'queued' && item.requesterId === currentUser.id) {
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn-danger btn-tiny';
      removeBtn.textContent = 'Remove';
      removeBtn.addEventListener('click', () => removeOwnRequest(item.id, removeBtn));
      top.append(removeBtn);
    }

    const meta = document.createElement('div');
    meta.className = 'queue-item-meta';
    const prefix = item.status === 'played' ? 'Played · ' : '';
    meta.textContent = `${prefix}!bsr ${item.bsrKey} · ${item.requesterName}`;

    li.append(top, meta);
    queueList.append(li);
  }
}

/* ---------- API Actions ---------- */

async function submitSongRequest(map, button) {
  if (!activeRoomKey) return;
  button.disabled = true;
  setBanner(requestStatus, `Requesting "${map.title}"...`);

  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(activeRoomKey)}/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bsrKey: map.bsrKey,
        title: map.title,
        mapper: map.mapper,
        coverUrl: map.coverUrl,
        duration: map.duration,
        bpm: map.bpm,
        requiredMods: map.requiredMods || [],
        requesterId: currentUser.id,
        requesterName: currentUser.name,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      setBanner(requestStatus, data?.error || `Request failed (${res.status})`, 'error');
      button.disabled = false;
      return;
    }

    roomState = data;
    renderRoomState();
    setBanner(requestStatus, `Requested "${map.title}" (!bsr ${map.bsrKey}).`, 'ok');
  } catch (err) {
    setBanner(requestStatus, `Request error: ${err.message}`, 'error');
    button.disabled = false;
  }
}

async function removeOwnRequest(requestId, button) {
  if (!activeRoomKey) return;
  button.disabled = true;

  try {
    const res = await fetch(
      `/api/rooms/${encodeURIComponent(activeRoomKey)}/requests/${requestId}?requesterId=${encodeURIComponent(currentUser.id)}`,
      { method: 'DELETE' },
    );
    const data = await res.json();
    if (!res.ok) {
      setBanner(requestStatus, data?.error || 'Could not remove request.', 'error');
      button.disabled = false;
      return;
    }
    roomState = data;
    renderRoomState();
    setBanner(requestStatus, 'Removed your request.', 'ok');
  } catch (err) {
    setBanner(requestStatus, `Remove error: ${err.message}`, 'error');
    button.disabled = false;
  }
}

async function loadMaps({ append = false } = {}) {
  if (isLoadingMaps) return;
  isLoadingMaps = true;
  searchButton.disabled = true;
  gridError.classList.add('hidden');
  gridLoader.classList.remove('hidden');

  if (!append) {
    currentPage = 0;
    lastQuery = searchInput.value.trim();
    loadedMaps = [];
    isDirectKeyLookup = false;
    hasMoreMaps = false;
    if (scrollObserver) {
      scrollObserver.disconnect();
      scrollObserver = null;
    }
    setBanner(requestStatus, 'Loading BeatSaver maps...');
    renderSongsGrid();
  } else {
    currentPage += 1;
  }

  try {
    if (!append && lastQuery) {
      const directKey = extractBsrKey(lastQuery);
      if (directKey) {
        const exact = await lookupMapByKey(directKey);
        if (exact) {
          loadedMaps = [exact];
          isDirectKeyLookup = true;
          hasMoreMaps = false;
          setBanner(requestStatus, `Found map !bsr ${exact.bsrKey}.`, 'ok');
          return;
        }
      }
    }

    const minVal = minNpsInput.value.trim();
    const maxVal = maxNpsInput.value.trim();
    const results = await searchMaps({
      query: lastQuery,
      page: currentPage,
      sortOrder: sortSelect.value,
      ...filters,
      minNps: minVal !== '' ? Number(minVal) : null,
      maxNps: maxVal !== '' ? Number(maxVal) : null,
    });

    loadedMaps = append ? [...loadedMaps, ...results] : results;
    hasMoreMaps = results.length >= 20 && !isDirectKeyLookup;

    if (!append) {
      setBanner(
        requestStatus,
        loadedMaps.length === 0
          ? 'No matching BeatSaver maps found.'
          : `Showing ${loadedMaps.length} map(s).`,
      );
    } else if (results.length > 0) {
      setBanner(requestStatus, `Showing ${loadedMaps.length} map(s).`);
    }
  } catch (err) {
    lastFailedAppend = append;
    gridErrorText.textContent = `Could not load BeatSaver maps: ${err.message}`;
    gridError.classList.remove('hidden');
    setBanner(requestStatus, `BeatSaver error: ${err.message}`, 'error');
    if (append) {
      currentPage = Math.max(0, currentPage - 1);
    }
  } finally {
    isLoadingMaps = false;
    searchButton.disabled = false;
    gridLoader.classList.add('hidden');
    renderSongsGrid();
  }
}

/* ---------- Events ---------- */

roomForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = normalizeRoomCode(roomCodeInput.value);
  if (!code) {
    setBanner(roomStatus, 'Enter a valid room code.', 'error');
    roomCodeInput.focus();
    return;
  }

  linkButton.disabled = true;
  setBanner(roomStatus, `Checking ${code}...`);

  try {
    const check = await fetch(`/api/rooms/${encodeURIComponent(code)}`);
    if (!check.ok) {
      const errData = await check.json().catch(() => ({}));
      setBanner(roomStatus, errData.error || `Room ${code} not found.`, 'error');
      return;
    }

    const linkResp = await fetch(`/api/instances/${encodeURIComponent(instanceId)}/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomKey: code, linkedBy: currentUser.name }),
    });
    if (!linkResp.ok) {
      throw new Error(`Failed to sync room (${linkResp.status})`);
    }

    applyActiveRoomKey(code, currentUser.name);
  } catch (err) {
    setBanner(roomStatus, `Error joining room: ${err.message}`, 'error');
  } finally {
    linkButton.disabled = false;
  }
});

unlinkButton.addEventListener('click', async () => {
  unlinkButton.disabled = true;
  try {
    await fetch(`/api/instances/${encodeURIComponent(instanceId)}/link`, {
      method: 'DELETE',
    });
    applyActiveRoomKey(null);
  } catch (err) {
    setBanner(roomStatus, `Failed to unlink: ${err.message}`, 'error');
  } finally {
    unlinkButton.disabled = false;
  }
});

searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (searchInput.value.trim() && sortSelect.value === 'Rating') {
    sortSelect.value = 'Relevance';
  }
  loadMaps({ append: false });
});

sortSelect.addEventListener('change', () => loadMaps({ append: false }));
minNpsInput.addEventListener('change', () => loadMaps({ append: false }));
maxNpsInput.addEventListener('change', () => loadMaps({ append: false }));

for (const pill of filterPills) {
  pill.addEventListener('click', () => {
    const key = pill.dataset.filter;
    filters[key] = !filters[key];
    pill.setAttribute('aria-pressed', String(filters[key]));
    loadMaps({ append: false });
  });
}

gridRetryButton.addEventListener('click', () => {
  loadMaps({ append: lastFailedAppend });
});

for (const tab of mobileTabs) {
  tab.addEventListener('click', () => {
    const target = tab.dataset.tab;
    activityShell.dataset.mobileTab = target;
    for (const btn of mobileTabs) {
      const active = btn === tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    if (target === 'songs') {
      observeSecondToLastCard();
    }
  });
}

searchInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.isComposing) event.preventDefault();
});
roomCodeInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.isComposing) event.preventDefault();
});

async function loadLatestModRelease() {
  const btn = document.getElementById('download-mod-btn');
  const meta = document.getElementById('download-mod-meta');
  if (!btn || !meta) return;

  try {
    const res = await fetch(
      'https://api.github.com/repos/weegeeday/DiscordSaberQueue/releases/latest',
      { headers: { Accept: 'application/vnd.github+json' } },
    );
    if (res.status === 404) {
      meta.textContent = 'No release published yet.';
      return;
    }
    if (!res.ok) return;

    const release = await res.json();
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const dllAsset = assets.find((a) =>
      String(a.name || '').toLowerCase().endsWith('.dll'),
    );

    if (dllAsset?.browser_download_url) {
      btn.href = dllAsset.browser_download_url;
      btn.textContent = `Download ${dllAsset.name}`;
      meta.textContent = release.tag_name ? `Latest: ${release.tag_name}` : '';
    } else if (release.html_url) {
      btn.href = release.html_url;
      meta.textContent = release.tag_name ? `Latest: ${release.tag_name}` : '';
    }
  } catch {
    // Keep default Releases page link silently on network errors.
  }
}

async function start() {
  const isInsideDiscord = new URLSearchParams(window.location.search).has('frame_id');
  if (!isInsideDiscord) {
    activityShell.classList.add('hidden');
    landingPage.classList.remove('hidden');
    loadLatestModRelease();
    return;
  }

  renderQueue();
  loadMaps({ append: false });
  const authed = await initAuth();
  if (authed) {
    connectInstanceSocket();
  }
}

start();
