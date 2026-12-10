// calendar.js
// Calendrier hockey.be : lu dans le fichier que le robot de l'appli Pronos Hockey met à jour
// (dépôt GitHub public pierresmons/pronos-hockey, data/hockey-snapshot.json).
// Format des matchs : [poule, date, heure, equipeA, equipeB, butsA, butsB, statut, lieu]

const SNAPSHOT_URL = 'https://raw.githubusercontent.com/pierresmons/pronos-hockey/main/data/hockey-snapshot.json';
const CACHE_MS = 5 * 60 * 1000;
const DAYS_AHEAD = 7;

let cache = null;

export async function loadCalendar(force = false) {
  if (!force && cache && Date.now() - cache.loadedAt < CACHE_MS) return cache;
  const res = await fetch(SNAPSHOT_URL, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Calendrier indisponible (erreur ${res.status})`);
  const s = await res.json();
  cache = { loadedAt: Date.now(), generated: s.generated, matches: extract(s) };
  return cache;
}

/// Date du jour au format AAAA-MM-JJ, à l'heure locale.
function localDay(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toLocaleDateString('sv-SE');
}

function extract(s) {
  const pools = s.pools || [];
  const teams = s.teams || [];
  const logos = s.logoUrls || {};
  const from = localDay(0);
  const to = localDay(DAYS_AHEAD);
  const out = [];

  for (const m of s.matches || []) {
    const pool = pools[m[0]];
    if (!pool || !/^\d+$/.test(String(pool[0]))) continue; // uniquement les poules hockey.be (pas EHL, Pro League…)
    const date = m[1];
    if (!date || date < from || date > to) continue;
    const poolName = pool[1] || '';
    const a = teams[m[3]];
    const b = teams[m[4]];
    if (!a || !b) continue;
    out.push({
      date,
      time: m[2] || '',
      pool: poolName,
      a,
      b,
      venue: m[8] || '',
      logoA: logoFor(logos, a),
      logoB: logoFor(logos, b),
      indoor: /Indoor/i.test(poolName),
      category: categoryOf(poolName),
      format: suggestFormat(poolName),
    });
  }
  out.sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time) || x.a.localeCompare(y.a));
  return out;
}

/// "Old Club U19B-1" -> logo de l'équipe, sinon du club "Old Club".
function logoFor(logos, team) {
  if (logos[team]) return logos[team];
  const club = team.replace(/\s+\S+$/, '');
  return logos[club] || null;
}

const CATEGORY_ORDER = ['U7', 'U8', 'U9', 'U10', 'U11', 'U12', 'U14', 'U16', 'U19', 'Dames', 'Messieurs', 'Autres'];

export function categoryOf(poolName) {
  const head = poolName.split(' - ')[0];
  const age = head.match(/\bU(\d+)\b/);
  if (age) return 'U' + age[1];
  if (/Women|Dames|Ladies/i.test(head)) return 'Dames';
  if (/Men|Heren|Gentlem/i.test(head)) return 'Messieurs';
  return 'Autres';
}

export function categoriesIn(list) {
  const present = new Set(list.map((m) => m.category));
  return CATEGORY_ORDER.filter((c) => present.has(c));
}

/// Format proposé d'après le nom de la poule (à vérifier par l'arbitre).
/// Règlement sportif 2026-2027 : indoor 4×15, sauf Honneur Belgian League et U9 à U12 en 4×10 ;
/// outdoor 2×35, sauf Belgian League 4×17:30, Gents / Ladies / U14 2×30, U10 à U12 2×25.
export function suggestFormat(poolName) {
  const head = poolName.split(' - ')[0];
  const age = Number((head.match(/\bU(\d+)\b/) || [])[1] || 0);
  if (/Indoor/i.test(poolName)) {
    if (age >= 9 && age <= 12) return 'quarters10';
    if (!age && /^(Men|Women) Indoor$/i.test(head) && /Nat\. Honour/i.test(poolName)) return 'quarters10';
    return 'quarters15';
  }
  if (/^Belgian League/i.test(head)) return 'quarters175';
  if (age >= 10 && age <= 12) return 'halves25';
  if (age === 14 || /Ladies|Gentlem/i.test(head)) return 'halves30';
  return 'halves35';
}

/// "2026-12-12" -> "samedi 12 décembre"
export function dayLabel(iso) {
  const today = localDay(0);
  const tomorrow = localDay(1);
  if (iso === today) return "Aujourd'hui";
  if (iso === tomorrow) return 'Demain';
  const [y, mo, d] = iso.split('-').map(Number);
  const s = new Date(y, mo - 1, d).toLocaleDateString('fr-BE', { weekday: 'long', day: 'numeric', month: 'long' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/// "Chaussée de Tongres 292, 4000 Rocourt" -> "Rocourt"
export function shortVenue(venue) {
  const m = (venue || '').match(/\d{4}\s+(.+)$/);
  return m ? m[1].trim() : (venue || '').split(',').pop().trim();
}
