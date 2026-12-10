// model.js
// HockeyMatchManager web — modèle de données et logique de match.
// Traduction de SDModels.swift et MatchHelpers.swift.
// Les dates sont stockées en millisecondes (Date.now()).

// MARK: - Formats

// Durées : Règlement sportif hockey.be 2026-2027 (Outdoor art. 34, Indoor art. 29).
// Cartons : outdoor vert 2 min, jaune 5 min min. ; indoor vert 1 min, jaune 2 ou 4 min (Règles de jeu indoor 14.1).
// Préparation d'un PC : 40 s outdoor, 30 s indoor.
const OUTDOOR = { indoor: false, green: 120, yellow: 300, pc: 40 };
const INDOOR = { indoor: true, green: 60, yellow: 120, pc: 30 };

export const FORMATS = {
  halves35:    { ...OUTDOOR, periods: 2, duration: 35 * 60,      label: '2×35',    hint: 'Outdoor (par défaut)' },
  quarters175: { ...OUTDOOR, periods: 4, duration: 17 * 60 + 30, label: '4×17:30', hint: 'Belgian League' },
  halves30:    { ...OUTDOOR, periods: 2, duration: 30 * 60,      label: '2×30',    hint: 'Gents, Ladies, U14' },
  halves25:    { ...OUTDOOR, periods: 2, duration: 25 * 60,      label: '2×25',    hint: 'U10 à U12' },
  quarters15:  { ...INDOOR,  periods: 4, duration: 15 * 60,      label: '4×15',    hint: 'Indoor (par défaut)' },
  quarters10:  { ...INDOOR,  periods: 4, duration: 10 * 60,      label: '4×10',    hint: 'Indoor Honneur, U9 à U12' },
};

export const OUTDOOR_FORMATS = ['halves35', 'quarters175', 'halves30', 'halves25'];
export const INDOOR_FORMATS = ['quarters15', 'quarters10'];

export function formatOf(m) {
  return FORMATS[m.format] || FORMATS.halves35;
}

export function pcSeconds(m) {
  return formatOf(m).pc;
}
export const MAX_PLAYERS = 16;

// MARK: - Identifiants

export function uuid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  // Repli pour les contextes non sécurisés (ex. ouverture via file://)
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/// Jeton de partage aléatoire (22 caractères, environ 130 bits).
export function randomToken(length = 22) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

// MARK: - Stockage local

const STORAGE_KEY = 'hmm.matches.v1';

export function loadMatches() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveMatches(list) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    return true;
  } catch (err) {
    console.error('Erreur sauvegarde', err);
    return false;
  }
}

// MARK: - Création

export function defaultSelections() {
  const result = [{ number: 1, isGK: true, isCaptain: false, name: '' }];
  for (let n = 2; n <= 16; n++) result.push({ number: n, isGK: false, isCaptain: false, name: '' });
  return result;
}

export function newMatchDraft() {
  return {
    teamAName: '',
    teamBName: '',
    format: 'halves35',
    yellowDefaultSeconds: 300,
    selections: { A: defaultSelections(), B: defaultSelections() },
    info: null, // { date, time, pool, venue, logoA, logoB, source } si importé du calendrier
    colors: null, // { A, B } couleurs d'équipe choisies à la main (sinon calculées d'après les clubs)
  };
}

export function draftIsValid(d) {
  return d.teamAName.trim() !== '' && d.teamBName.trim() !== ''
    && d.selections.A.length > 0 && d.selections.B.length > 0;
}

function buildTeam(name, selections) {
  return {
    id: uuid(),
    name: name.trim(),
    players: [...selections]
      .sort((a, b) => a.number - b.number)
      .map((s) => ({
        id: uuid(),
        number: s.number,
        name: (s.name || '').trim(),
        isGK: !!s.isGK,
        isCaptain: !!s.isCaptain,
      })),
  };
}

export function createMatchFromDraft(d, now = Date.now()) {
  const match = {
    id: uuid(),
    createdAt: now,
    format: d.format,
    yellowDefaultSeconds: d.yellowDefaultSeconds,
    teamA: buildTeam(d.teamAName, d.selections.A),
    teamB: buildTeam(d.teamBName, d.selections.B),
    events: [],
    clockPeriodIndex: 0,
    clockAccumulatedSeconds: 0,
    clockIsRunning: false,
    clockStartedAt: null,
    info: d.info || null,
    colors: d.colors || null,
  };
  match.events.push(makeEvent(match, 'periodStart', {}, now));
  return match;
}

// MARK: - Durées et chrono

export function periodDuration(m) {
  return formatOf(m).duration;
}

export function totalPeriods(m) {
  return formatOf(m).periods;
}

export function formatMMSS(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

export function displayedSeconds(m, now = Date.now()) {
  const max = periodDuration(m);
  if (m.clockIsRunning && m.clockStartedAt != null) {
    const delta = Math.max(0, Math.floor((now - m.clockStartedAt) / 1000));
    return Math.min(max, m.clockAccumulatedSeconds + delta);
  }
  return Math.min(max, m.clockAccumulatedSeconds);
}

export function runningGameSeconds(m, now = Date.now()) {
  return m.clockPeriodIndex * periodDuration(m) + displayedSeconds(m, now);
}

export function isLastPeriod(m) {
  return m.clockPeriodIndex >= totalPeriods(m) - 1;
}

export function isMatchFinished(m) {
  return isLastPeriod(m) && !m.clockIsRunning && m.clockAccumulatedSeconds >= periodDuration(m);
}

export function isNotStarted(m) {
  return m.clockAccumulatedSeconds === 0 && !m.clockIsRunning && m.clockPeriodIndex === 0;
}

export function periodLabelFromIndex(m, index) {
  return (totalPeriods(m) === 4 ? 'Q' : 'H') + (index + 1);
}

export function periodLabel(m) {
  return periodLabelFromIndex(m, m.clockPeriodIndex);
}

// MARK: - Actions sur le chrono

export function startClock(m, now = Date.now()) {
  if (m.clockIsRunning || isMatchFinished(m)) return false;
  m.clockIsRunning = true;
  m.clockStartedAt = now;
  return true;
}

export function pauseClock(m, now = Date.now()) {
  if (!m.clockIsRunning) return false;
  m.clockAccumulatedSeconds = displayedSeconds(m, now);
  m.clockIsRunning = false;
  m.clockStartedAt = null;
  return true;
}

export function addManualSeconds(m, delta, now = Date.now()) {
  const max = periodDuration(m);
  const value = Math.min(max, Math.max(0, displayedSeconds(m, now) + delta));
  m.clockAccumulatedSeconds = value;
  if (m.clockIsRunning) m.clockStartedAt = now;
}

export function nextPeriod(m, now = Date.now()) {
  pauseClock(m, now);
  if (m.clockPeriodIndex + 1 < totalPeriods(m)) {
    m.clockPeriodIndex += 1;
    m.clockAccumulatedSeconds = 0;
    m.clockIsRunning = false;
    m.clockStartedAt = null;
    return true;
  }
  return false;
}

/// Si le chrono a atteint la fin de période, on l'arrête. Retourne true si c'est le cas.
export function clampPeriodEnd(m, now = Date.now()) {
  if (!m.clockIsRunning) return false;
  const max = periodDuration(m);
  if (displayedSeconds(m, now) < max) return false;
  m.clockAccumulatedSeconds = max;
  m.clockIsRunning = false;
  m.clockStartedAt = null;
  return true;
}

// MARK: - Événements

export function makeEvent(m, type, opts = {}, now = Date.now()) {
  return {
    id: uuid(),
    type,
    teamId: opts.teamId ?? null,
    playerId: opts.playerId ?? null,
    periodIndex: m.clockPeriodIndex,
    secondsIntoPeriod: displayedSeconds(m, now),
    runningGameSeconds: runningGameSeconds(m, now),
    wallClock: now,
    durationSeconds: opts.durationSeconds ?? null,
    voidedByEventId: null,
    note: opts.note ?? null,
  };
}

export function addEvent(m, type, opts = {}, now = Date.now()) {
  const e = makeEvent(m, type, opts, now);
  m.events.push(e);
  return e;
}

export function isValidEvent(e) {
  return e.type !== 'void' && e.voidedByEventId == null;
}

// À temps de jeu et heure égaux, l'ordre d'enregistrement départage.
export function sortedEventsOldestFirst(m) {
  return m.events
    .map((e, i) => ({ e, i }))
    .sort((x, y) =>
      (x.e.runningGameSeconds - y.e.runningGameSeconds)
      || (x.e.wallClock - y.e.wallClock)
      || (x.i - y.i))
    .map((x) => x.e);
}

export function sortedEventsNewestFirst(m) {
  return sortedEventsOldestFirst(m).reverse();
}

/// Annule le dernier événement valide (hors début de période). Retourne l'événement annulé.
export function undoLastEvent(m) {
  const last = sortedEventsNewestFirst(m).find((e) => isValidEvent(e) && e.type !== 'periodStart');
  if (!last) return null;
  last.voidedByEventId = uuid();
  return last;
}

// MARK: - Comptages

function countFor(m, type) {
  const valid = m.events.filter(isValidEvent);
  return {
    a: valid.filter((e) => e.type === type && e.teamId === m.teamA.id).length,
    b: valid.filter((e) => e.type === type && e.teamId === m.teamB.id).length,
  };
}

export const currentScore = (m) => countFor(m, 'goal');
export const currentPCs = (m) => countFor(m, 'penaltyCorner');
export const currentStrokes = (m) => countFor(m, 'stroke');

export function scorePerPeriod(m) {
  const out = [];
  for (let i = 0; i < totalPeriods(m); i++) {
    const goals = m.events.filter((e) => isValidEvent(e) && e.type === 'goal' && e.periodIndex === i);
    out.push({
      label: periodLabelFromIndex(m, i),
      a: goals.filter((e) => e.teamId === m.teamA.id).length,
      b: goals.filter((e) => e.teamId === m.teamB.id).length,
    });
  }
  return out;
}

// MARK: - Suspensions

export function cardDuration(m, e) {
  if (e.type === 'cardGreen') return formatOf(m).green;
  if (e.type === 'cardYellow') return e.durationSeconds ?? m.yellowDefaultSeconds;
  return null;
}

export function activeSuspensions(m, now = Date.now()) {
  const nowRGS = runningGameSeconds(m, now);
  const result = [];
  for (const e of m.events) {
    if (!isValidEvent(e)) continue;
    if (e.type === 'cardGreen' || e.type === 'cardYellow') {
      const remaining = e.runningGameSeconds + cardDuration(m, e) - nowRGS;
      if (remaining > 0) result.push({ id: e.id, teamId: e.teamId, playerId: e.playerId, type: e.type, remainingSeconds: remaining });
    } else if (e.type === 'cardRed') {
      result.push({ id: e.id, teamId: e.teamId, playerId: e.playerId, type: e.type, remainingSeconds: null });
    }
  }
  return result.sort((x, y) => (x.remainingSeconds ?? Infinity) - (y.remainingSeconds ?? Infinity));
}

/// Cartons verts/jaunes déjà terminés (pour ne pas re-sonner à la réouverture d'un match).
export function finishedTimedCardIds(m, now = Date.now()) {
  const nowRGS = runningGameSeconds(m, now);
  return m.events
    .filter((e) => isValidEvent(e) && (e.type === 'cardGreen' || e.type === 'cardYellow'))
    .filter((e) => nowRGS >= e.runningGameSeconds + cardDuration(m, e))
    .map((e) => e.id);
}

// MARK: - Libellés

export function teamById(m, teamId) {
  if (teamId === m.teamA.id) return m.teamA;
  if (teamId === m.teamB.id) return m.teamB;
  return null;
}

export function teamName(m, teamId) {
  return teamById(m, teamId)?.name ?? '';
}

export function playerLabel(m, teamId, playerId) {
  const p = teamById(m, teamId)?.players.find((x) => x.id === playerId);
  if (!p) return '';
  return p.name ? `#${p.number} ${p.name}` : `#${p.number}`;
}

export function playerNumberLabel(m, teamId, playerId) {
  const p = teamById(m, teamId)?.players.find((x) => x.id === playerId);
  return p ? `#${p.number}` : '';
}

export function eventTitle(e) {
  switch (e.type) {
    case 'periodStart':   return 'Début période';
    case 'goal':          return 'But';
    case 'cardGreen':     return 'Carton vert';
    case 'cardYellow':    return 'Carton jaune';
    case 'cardRed':       return 'Carton rouge';
    case 'penaltyCorner': return 'Penalty corner';
    case 'stroke':        return 'Stroke';
    case 'void':          return 'Annulation';
    case 'matchEdit':     return 'Modification du match';
    default:              return e.type;
  }
}

export function eventTimeLabel(m, e) {
  return `${periodLabelFromIndex(m, e.periodIndex)} ${formatMMSS(e.secondsIntoPeriod)}`;
}

export function goalHistory(m, teamId) {
  return m.events
    .filter((e) => isValidEvent(e) && e.type === 'goal' && e.teamId === teamId)
    .sort((a, b) => a.runningGameSeconds - b.runningGameSeconds)
    .map((e) => ({
      eventId: e.id,
      timeLabel: eventTimeLabel(m, e),
      scorerLabel: playerLabel(m, teamId, e.playerId) || '—',
    }));
}

// MARK: - Rapport texte

export function reportText(m) {
  const score = currentScore(m);
  const pcs = currentPCs(m);
  const strokes = currentStrokes(m);
  const A = m.teamA.name;
  const B = m.teamB.name;
  const lines = [];

  lines.push(`Match: ${A} vs ${B}`);
  lines.push(`Format: ${formatOf(m).label}${formatOf(m).indoor ? ' (indoor)' : ''}`);
  if (m.info?.pool) lines.push(`Compétition: ${m.info.pool}`);
  if (m.info?.date) lines.push(`Date: ${m.info.date.split('-').reverse().join('/')}${m.info.time ? ' ' + m.info.time : ''}`);
  if (m.info?.venue) lines.push(`Lieu: ${m.info.venue}`);
  lines.push(`Score: ${A} ${score.a} - ${score.b} ${B}`);
  for (const p of scorePerPeriod(m)) lines.push(`  ${p.label} : ${p.a} - ${p.b}`);
  lines.push(`Penalty Corners: ${A} ${pcs.a} - ${pcs.b} ${B}`);
  lines.push(`Strokes: ${A} ${strokes.a} - ${strokes.b} ${B}`);
  lines.push('');

  for (const team of [m.teamA, m.teamB]) {
    lines.push(`Équipe: ${team.name}`);
    for (const p of [...team.players].sort((x, y) => x.number - y.number)) {
      let badge = '';
      if (p.isGK && p.isCaptain) badge = ' [GK · C]';
      else if (p.isGK) badge = ' [GK]';
      else if (p.isCaptain) badge = ' [C]';
      lines.push(`  #${p.number}${p.name ? '  ' + p.name : ''}${badge}`);
    }
    lines.push('');
  }

  lines.push('Timeline:');
  for (const e of sortedEventsOldestFirst(m)) {
    const prefix = isValidEvent(e) ? '' : '[ANNULÉ] ';
    let line = `- ${prefix}[${eventTimeLabel(m, e)}] ${eventTitle(e)}`;
    const t = teamName(m, e.teamId);
    const p = playerLabel(m, e.teamId, e.playerId);
    if (t) line += ` - ${t}`;
    if (p) line += ` - ${p}`;
    if (e.type === 'cardGreen' || e.type === 'cardYellow') line += ` - ${formatMMSS(cardDuration(m, e))}`;
    else if (e.type === 'matchEdit' && e.note) line += ` (${e.note})`;
    lines.push(line);
  }
  return lines.join('\n');
}

// MARK: - Vue publique (parents)
// Les parents ne reçoivent jamais les noms : uniquement les numéros.
// Seuls les événements valides et autorisés par les réglages du partage sont envoyés.

export function publicSnapshot(m, opts = {}) {
  const share = m.share || {};
  const showCards = share.showCards !== false;
  const showPC = share.showPC !== false;
  const allowed = new Set(['goal']);
  if (showCards) ['cardGreen', 'cardYellow', 'cardRed'].forEach((t) => allowed.add(t));
  if (showPC) ['penaltyCorner', 'stroke'].forEach((t) => allowed.add(t));

  const strip = (team) => ({
    id: team.id,
    name: team.name,
    players: team.players.map((p) => ({ id: p.id, number: p.number, name: '', isGK: false, isCaptain: false })),
  });

  return {
    v: 1,
    sentAt: opts.now ?? Date.now(),
    showCards,
    showPC,
    format: m.format,
    yellowDefaultSeconds: m.yellowDefaultSeconds,
    teamA: strip(m.teamA),
    teamB: strip(m.teamB),
    clockPeriodIndex: m.clockPeriodIndex,
    clockAccumulatedSeconds: m.clockAccumulatedSeconds,
    clockIsRunning: m.clockIsRunning,
    clockStartedAt: m.clockStartedAt,
    pcEnd: showPC ? (opts.pcEnd ?? null) : null,
    colors: m.colors || null,
    info: m.info ? { date: m.info.date, time: m.info.time, pool: m.info.pool, venue: m.info.venue, logoA: m.info.logoA, logoB: m.info.logoB } : null,
    events: m.events
      .filter((e) => isValidEvent(e) && allowed.has(e.type))
      .map((e) => ({ ...e, note: null })),
  };
}

export function matchFromSnapshot(s) {
  return {
    id: 'shared',
    createdAt: 0,
    format: s.format,
    yellowDefaultSeconds: s.yellowDefaultSeconds,
    teamA: s.teamA,
    teamB: s.teamB,
    events: s.events || [],
    clockPeriodIndex: s.clockPeriodIndex,
    clockAccumulatedSeconds: s.clockAccumulatedSeconds,
    clockIsRunning: s.clockIsRunning,
    clockStartedAt: s.clockStartedAt,
    info: s.info || null,
    colors: s.colors || null,
  };
}
