function isInsideDiscordFrame() {
  return new URLSearchParams(window.location.search).has('frame_id');
}

function shouldProxyBeatSaver() {
  return isInsideDiscordFrame() || window.location.hostname === 'localhost';
}

function getBeatSaverBase() {
  return shouldProxyBeatSaver() ? '/beatsaver' : 'https://api.beatsaver.com';
}

export function rewriteCdnUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  if (!shouldProxyBeatSaver()) return rawUrl;
  return rawUrl.replace(/^https?:\/\/(?:[a-z0-9-]+\.)?beatsaver\.com\//i, '/beatsaver-cdn/');
}

export function extractBsrKey(raw) {
  const input = String(raw ?? '').trim();
  if (!input) return null;

  const cmdMatch = input.match(/^!bsr\s+([a-f0-9]{1,8})$/i);
  if (cmdMatch) return cmdMatch[1].toLowerCase();

  const urlMatch = input.match(/beatsaver\.com\/(?:maps|beatmap)\/([a-f0-9]{1,8})/i);
  if (urlMatch) return urlMatch[1].toLowerCase();

  if (/^[a-f0-9]{1,6}$/i.test(input)) {
    return input.toLowerCase();
  }

  return null;
}

function normalizeMap(doc) {
  const latestVersion = Array.isArray(doc.versions) ? doc.versions[0] : null;
  const rawCover = latestVersion?.coverURL || '';
  const rawPreview = latestVersion?.previewURL || '';
  const diffs = Array.isArray(latestVersion?.diffs)
    ? latestVersion.diffs.map((d) => ({
        characteristic: d.characteristic || 'Standard',
        difficulty: d.difficulty || '',
        nps: Number(d.nps ?? 0),
        notes: Number(d.notes ?? 0),
        njs: Number(d.njs ?? 0),
        chroma: Boolean(d.chroma),
        ne: Boolean(d.ne),
        me: Boolean(d.me),
        cinema: Boolean(d.cinema),
      }))
    : [];

  // A mod is considered required when every difficulty in the latest version uses it
  const hasDiffs = diffs.length > 0;
  const requiredMods = [];
  if (hasDiffs && diffs.every((d) => d.ne)) requiredMods.push('noodle');
  if (hasDiffs && diffs.every((d) => d.me)) requiredMods.push('mappingExtensions');
  if (hasDiffs && diffs.every((d) => d.chroma)) requiredMods.push('chroma');

  const usesMods = {
    noodle: diffs.some((d) => d.ne),
    chroma: diffs.some((d) => d.chroma),
    mappingExtensions: diffs.some((d) => d.me),
    cinema: diffs.some((d) => d.cinema),
  };

  return {
    bsrKey: String(doc.id ?? '').toLowerCase(),
    title: doc.name || doc.metadata?.songName || 'Untitled',
    songName: doc.metadata?.songName || doc.name || 'Untitled',
    songAuthor: doc.metadata?.songAuthorName || '',
    mapper: doc.metadata?.levelAuthorName || doc.uploader?.name || 'Unknown mapper',
    description: String(doc.description ?? '').trim(),
    coverUrl: rawCover,
    coverSrc: rewriteCdnUrl(rawCover),
    previewUrl: rawPreview,
    previewSrc: rewriteCdnUrl(rawPreview),
    duration: Number(doc.metadata?.duration ?? 0),
    bpm: Number(doc.metadata?.bpm ?? 0),
    upvotes: Number(doc.stats?.upvotes ?? 0),
    downvotes: Number(doc.stats?.downvotes ?? 0),
    score: Number(doc.stats?.score ?? 0),
    ranked: Boolean(doc.ranked),
    curated: Boolean(doc.curatedAt),
    verified: Boolean(doc.uploader?.verifiedMapper),
    nsfw: Boolean(doc.nsfw),
    requiredMods,
    usesMods,
    diffs,
  };
}

export const MOD_LABELS = {
  noodle: 'Noodle Extensions',
  chroma: 'Chroma',
  mappingExtensions: 'Mapping Extensions',
  cinema: 'Cinema',
};

export function getMissingMods(map, clientMods) {
  if (!clientMods || !Array.isArray(map?.requiredMods)) return [];
  return map.requiredMods.filter((m) => m in clientMods && !clientMods[m]);
}

export async function lookupMapByKey(key) {
  const base = getBeatSaverBase();
  const res = await fetch(`${base}/maps/id/${encodeURIComponent(key.toLowerCase())}`);
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`BeatSaver lookup failed (${res.status})`);
  }
  const doc = await res.json();
  return normalizeMap(doc);
}

/**
 * Search BeatSaver maps with optional filters and pagination.
 */
export async function searchMaps({
  query = '',
  page = 0,
  sortOrder = 'Relevance',
  ranked = false,
  curated = false,
  verified = false,
  chroma = false,
  noodle = false,
  minNps = null,
  maxNps = null,
} = {}) {
  const base = getBeatSaverBase();
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  params.set('sortOrder', sortOrder);

  if (ranked) params.set('ranked', 'true');
  if (curated) params.set('curated', 'true');
  if (verified) params.set('verified', 'true');
  if (chroma) params.set('chroma', 'true');
  if (noodle) params.set('noodle', 'true');
  if (minNps !== null && Number.isFinite(minNps) && minNps >= 0) {
    params.set('minNps', String(minNps));
  }
  if (maxNps !== null && Number.isFinite(maxNps) && maxNps > 0) {
    params.set('maxNps', String(maxNps));
  }

  const res = await fetch(`${base}/search/text/${Math.max(0, page)}?${params.toString()}`);
  if (!res.ok) {
    throw new Error(`BeatSaver search failed (${res.status})`);
  }
  const data = await res.json();
  const docs = Array.isArray(data?.docs) ? data.docs : [];
  return docs.map(normalizeMap);
}

export function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
