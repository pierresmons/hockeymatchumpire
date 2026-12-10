// colors.js
// Couleurs des équipes : tirées des logos des clubs (data/club-colors.json, calculé chaque semaine
// par la tâche GitHub « Couleurs des clubs »), avec des couleurs par défaut sinon.

export const DEFAULT_A = '#1F5F8F';
export const DEFAULT_B = '#C8382B';
export const PRESETS = ['#1F5F8F', '#C8382B', '#15803D', '#B45309', '#6D28D9', '#0E7490', '#BE185D', '#1F2937'];

let table = null;

export async function loadClubColors() {
  if (table) return table;
  try {
    const res = await fetch('data/club-colors.json', { cache: 'no-cache' });
    table = res.ok ? ((await res.json()).clubs || {}) : {};
  } catch {
    table = {};
  }
  return table;
}

export function clubTable() { return table || {}; }

/// "Old Club U19B-1" -> "Old Club" (le dernier mot est la catégorie et le numéro d'équipe)
export function clubOf(team) {
  const t = (team || '').trim();
  return /\s/.test(t) && /\d|-/.test(t.split(/\s+/).pop()) ? t.replace(/\s+\S+$/, '') : t;
}

function rgb(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
function hex([r, g, b]) {
  return '#' + [r, g, b].map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('').toUpperCase();
}
function lum([r, g, b]) {
  const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function hsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

/// Fonce la couleur jusqu'à un contraste de 4,5:1 avec du texte blanc.
export function readable(color) {
  let c = rgb(color);
  for (let i = 0; i < 30 && 1.05 / (lum(c) + 0.05) < 4.5; i++) c = c.map((x) => x * 0.92);
  return hex(c);
}

/// Version très claire de la couleur (fonds, badges).
export function tint(color, amount = 0.88) {
  return hex(rgb(color).map((x) => x + (255 - x) * amount));
}

function tooClose(a, b) {
  const [h1, s1] = hsl(rgb(a));
  const [h2, s2] = hsl(rgb(b));
  if (s1 < 0.2 && s2 < 0.2) return true; // deux couleurs grises / sombres
  if (s1 < 0.2 || s2 < 0.2) return false;
  const gap = Math.min(Math.abs(h1 - h2), 360 - Math.abs(h1 - h2));
  return gap < 40;
}

/// Couleurs des deux équipes d'après leurs clubs, en évitant deux couleurs trop proches.
export function pickTeamColors(teamA, teamB) {
  const t = clubTable();
  const a = t[clubOf(teamA)] || [];
  const b = t[clubOf(teamB)] || [];
  const ca = readable(a[0] || DEFAULT_A);
  let cb = readable(b[0] || DEFAULT_B);
  if (tooClose(ca, cb)) {
    const options = [b[1], DEFAULT_B, DEFAULT_A, ...PRESETS].filter(Boolean).map(readable);
    cb = options.find((c) => !tooClose(ca, c)) || DEFAULT_B;
  }
  return { A: ca, B: cb };
}

export function teamColor(m, key) {
  return m.colors?.[key] || (key === 'A' ? DEFAULT_A : DEFAULT_B);
}
