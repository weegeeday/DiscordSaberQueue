# SaberQueue Design Direction

Design Read: Utility web app for Discord voice-channel Beat Saber players and hosts, in a high-contrast pure-black language, dial ENERGY 1 / RHYTHM 1 / MOTION 1.

## Dials

- **ENERGY 1 (Calm):** Pure black background keeps focus on BeatSaver cover art and the live song queue without competing visual noise.
- **RHYTHM 1 (Uniform):** Predictable 4-column card grid on desktop (3/2 on smaller screens) and stacked right sidebar let users scan maps and queue status rapidly.
- **MOTION 1 (Minimal):** Only hover/active state shifts and a fetch spinner that respects `prefers-reduced-motion: reduce`.

## Palette

- `--bg: #000000` (pure black requested by owner; blends cleanly with dark Discord Activity windows and keeps focus on album art)
- `--surface: #0b0b0b` / `--surface-hover: #141414` (subtle 1-step elevation separating cards from the canvas without drop shadows)
- `--border: #2a2a2a` / `--border-strong: #4a4a4a` (structural separation instead of floating shadows)
- `--text: #f5f5f5` / `--text-muted: #9a9a9a` (high contrast >= 6.5:1 on `#000000` and `#0b0b0b`)
- `--focus: #5865f2` (single accent reserved for keyboard focus indicators, matching the host Discord platform)
- Semantic status colors only: `--ok: #6ee7b7` (open/connected), `--warn: #fcd34d` (closed), `--danger: #ff6b6b` (errors/missing mods/destructive actions)

## Typography

- **Sans:** `system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif` (zero extra webfont network cost inside Discord's iframe proxy; matches host OS readability)
- **Mono (`.mono`):** `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace` used strictly for tabular/scannable identifiers (8-character room codes, `!bsr` keys, NPS chips, BPM/duration metadata) where character distinction prevents typos.

## Border Radius Scale

- `--radius-sm: 4px` (compact mod requirement tags)
- `--radius-md: 6px` (buttons, inputs, queue items, difficulty chips)
- `--radius-lg: 8px` (cards, song cards, mobile tab container)
- `--radius-xl: 10px` (modal dialog)
- `--radius-pill: 999px` (circular preview play button, status badges, filter toggle pills)

## Identity Motif

Square album-art cards paired with fixed monospace `!bsr` map keys and a single-row live room code bar (`key:`) tailored specifically to Beat Saber request workflows.
