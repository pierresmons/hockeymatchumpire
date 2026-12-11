// suivi.js
// Page de suivi en direct pour les parents (lecture seule, sans compte).
// Elle reçoit une version du match sans noms (numéros uniquement) :
//  - au chargement et toutes les 30 s depuis la base (fonction get_shared_match),
//  - instantanément par diffusion en direct quand l'arbitre saisit quelque chose.
// Le chrono est recalculé ici à partir de l'heure de départ envoyée par l'arbitre.

import * as M from './model.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import * as Colors from './colors.js';

const app = document.getElementById('app');
const token = new URLSearchParams(location.search).get('t') || '';

const ui = { snap: null, status: 'loading', connected: false };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const sb = window.supabase?.createClient
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

function apply(snapshot) {
  if (!snapshot) return;
  if (ui.snap && (snapshot.sentAt || 0) < (ui.snap.sentAt || 0)) return; // version plus ancienne
  ui.snap = snapshot;
  ui.status = 'ok';
}

async function load() {
  if (!sb || token.length < 20) { ui.status = 'gone'; render(); return; }
  try {
    const { data, error } = await sb.rpc('get_shared_match', { p_token: token });
    if (error) throw error;
    if (!data) { ui.snap = null; ui.status = 'gone'; }
    else apply(data);
  } catch (err) {
    console.warn(err);
    if (!ui.snap) ui.status = 'error';
  }
  render();
}

function connect() {
  if (!sb || token.length < 20) return;
  const channel = sb.channel('share-' + token, { config: { presence: { key: M.uuid() } } });
  channel
    .on('broadcast', { event: 'snap' }, ({ payload }) => { apply(payload); render(); })
    .on('broadcast', { event: 'stop' }, () => { ui.snap = null; ui.status = 'gone'; render(); })
    .subscribe((status) => {
      ui.connected = status === 'SUBSCRIBED';
      if (ui.connected) {
        channel.track({ since: Date.now() });
        load(); // rattrape ce qui a pu être manqué pendant la déconnexion
      }
      render();
    });
}

// MARK: - Rendu (design E)

function logo(url, name, color) {
  const initials = (Colors.clubOf(name) || name).split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  const fallback = `<span class="sv-logo sv-initials" style="background:${color}">${esc(initials)}</span>`;
  if (!url) return fallback;
  return `<img class="sv-logo" src="${esc(url)}" alt="" referrerpolicy="no-referrer" onerror="this.outerHTML='${fallback.replace(/'/g, '&#39;').replace(/"/g, '&quot;')}'">`;
}

function cardChip(type) {
  const c = type === 'cardGreen' ? '#16A34A' : type === 'cardYellow' ? '#E0B100' : '#D3392C';
  return `<span class="sv-chip" style="background:${c}"></span>`;
}

function render() {
  if (ui.status === 'loading') { app.innerHTML = '<div class="msg"><b>Chargement…</b></div>'; return; }
  if (ui.status === 'gone') {
    app.innerHTML = `<div class="msg"><b>Ce suivi n'est plus disponible</b>Le partage a été arrêté ou le lien a expiré.</div>`;
    return;
  }
  if (ui.status === 'error' || !ui.snap) {
    app.innerHTML = `<div class="msg"><b>Connexion impossible</b>Vérifie ta connexion internet. La page réessaie toute seule.</div>`;
    return;
  }

  const s = ui.snap;
  const m = M.matchFromSnapshot(s);
  const now = Date.now();
  const cA = Colors.teamColor(m, 'A');
  const cB = Colors.teamColor(m, 'B');
  const colorOf = (teamId) => (teamId === m.teamA.id ? cA : cB);
  const score = M.currentScore(m);
  const finished = M.isMatchFinished(m);
  const notStarted = M.isNotStarted(m) && !m.events.length;
  const clock = `${M.periodLabel(m)} · ${M.formatMMSS(M.displayedSeconds(m, now))}`;

  let status;
  if (finished) status = '<span class="sv-status done">Terminé</span>';
  else if (notStarted) status = `<span class="sv-status">${m.info?.time ? 'Coup d\'envoi ' + esc(m.info.time) : 'À venir'}</span>`;
  else if (m.clockIsRunning) status = '<span class="sv-status live"><span class="dot"></span>En direct</span>';
  else status = '<span class="sv-status pause">Pause</span>';

  // Chrono bien visible sous le score (sauf avant le coup d'envoi)
  const clockHtml = notStarted ? '' : `
    <div class="sv-clock ${finished ? 'done' : m.clockIsRunning ? 'live' : 'pause'}">
      <span class="sv-clock-period">${finished ? 'Fin' : M.periodLabel(m)}</span>
      ${finished ? '' : `<span class="sv-clock-time num">${M.formatMMSS(M.displayedSeconds(m, now))}</span>`}
    </div>`;

  const pool = m.info?.pool ? m.info.pool.replace(/ (Indoor|Outdoor) - /, ' ').replace(/ - /g, ' ') : '';
  const tabs = M.scorePerPeriod(m).map((p, i) => {
    const cur = i === m.clockPeriodIndex && !finished && !notStarted;
    const future = i > m.clockPeriodIndex || notStarted;
    return `<span class="${cur ? 'cur' : ''} ${future ? 'fut' : ''}"><b>${p.label}</b>${future ? '' : ` ${p.a}-${p.b}`}</span>`;
  }).join('');

  // PC en cours
  let pcHtml = '';
  if (s.showPC && s.pcEnd && s.pcEnd > now) {
    const lastPC = M.sortedEventsNewestFirst(m).find((e) => e.type === 'penaltyCorner');
    const team = lastPC ? Colors.clubOf(M.teamName(m, lastPC.teamId)) : '';
    pcHtml = `<div class="sv-center"><span class="sv-pill"><span class="dot" style="background:#F97316"></span>Penalty corner en cours${team ? ' · ' + esc(team) : ''}</span></div>`;
  }

  // Suspensions en cours (chaque équipe de son côté)
  let suspHtml = '';
  if (s.showCards) {
    const all = M.activeSuspensions(m, now);
    const side = (teamId) => all.filter((x) => x.teamId === teamId).map((x) => `
      <span class="sv-susp">${cardChip(x.type)}<b>${esc(M.playerNumberLabel(m, x.teamId, x.playerId) || '?')}</b><span class="hint">${x.type === 'cardRed' ? 'exclu' : 'suspendu'}</span><b class="num rem">${x.remainingSeconds == null ? '' : M.formatMMSS(x.remainingSeconds)}</b></span>`).join('');
    const a = side(m.teamA.id);
    const b = side(m.teamB.id);
    if (a || b) suspHtml = `<div class="sv-susps"><div>${a}</div><div>${b}</div></div>`;
  }

  // Ligne de temps : par période, la plus récente en haut ; chaque équipe de son côté
  const events = M.sortedEventsNewestFirst(m);
  let lastPeriod = -1;
  let running = { a: score.a, b: score.b };
  const rows = events.map((e) => {
    let html = '';
    if (e.periodIndex !== lastPeriod) {
      lastPeriod = e.periodIndex;
      html += `<div class="sv-sep"><span>${M.periodLabelFromIndex(m, e.periodIndex)}</span></div>`;
    }
    const isA = e.teamId === m.teamA.id;
    const c = colorOf(e.teamId);
    const num = M.playerNumberLabel(m, e.teamId, e.playerId);
    let content;
    if (e.type === 'goal') {
      content = `<span class="sv-goal" style="background:${c}">But${num ? ' ' + esc(num) : ''} <span>· ${running.a}-${running.b}</span></span>`;
      if (isA) running.a--; else running.b--;
    } else if (e.type.startsWith('card')) {
      content = isA ? `<span class="sv-ev">${esc(num || 'Carton')}${cardChip(e.type)}</span>` : `<span class="sv-ev">${cardChip(e.type)}${esc(num || 'Carton')}</span>`;
    } else {
      content = `<span class="sv-ev" style="color:${c};font-weight:700">${e.type === 'penaltyCorner' ? 'Penalty corner' : 'Stroke'}</span>`;
    }
    const time = `<span class="sv-time num">${M.formatMMSS(e.secondsIntoPeriod)}</span>`;
    html += isA
      ? `<div class="sv-row"><span class="l">${content}</span>${time}<span></span></div>`
      : `<div class="sv-row"><span></span>${time}<span class="r">${content}</span></div>`;
    return html;
  }).join('');

  // Statistiques
  let stats = '';
  if (s.showPC) {
    const pcs = M.currentPCs(m);
    const st = M.currentStrokes(m);
    const total = pcs.a + pcs.b;
    stats = `
      <div class="sv-card sv-stats">
        <div class="sv-stat"><b style="color:${cA}">${pcs.a}</b>
          <div><span class="hint">Penalty corners</span>
            <div class="sv-bar">${total ? `<span style="flex:${pcs.a};background:${cA}"></span><span style="flex:${pcs.b};background:${cB}"></span>` : '<span style="flex:1;background:#E5E7EB"></span>'}</div>
          </div>
          <b style="color:${cB};text-align:right">${pcs.b}</b></div>
        <div class="sv-stat"><b>${st.a}</b><span class="hint" style="text-align:center">Strokes</span><b style="text-align:right">${st.b}</b></div>
      </div>`;
  }

  const when = m.info?.date ? `${m.info.date.split('-').reverse().slice(0, 2).join('/')}${m.info.time ? ' ' + m.info.time : ''}` : '';
  const foot = [when, m.info?.venue].filter(Boolean).join(' · ');

  app.innerHTML = `
    <header class="sv-head">
      <div class="sv-top"><span class="sv-pool">${esc(pool || 'Match de hockey')}</span>${status}</div>
      <div class="sv-teams">
        <div class="sv-team">${logo(m.info?.logoA, m.teamA.name, cA)}<span>${esc(m.teamA.name)}</span></div>
        <div class="sv-score num"><span style="color:${cA}">${score.a}</span><i>:</i><span style="color:${cB}">${score.b}</span></div>
        <div class="sv-team">${logo(m.info?.logoB, m.teamB.name, cB)}<span>${esc(m.teamB.name)}</span></div>
      </div>
      ${clockHtml}
      <div class="sv-tabs" style="grid-template-columns: repeat(${M.totalPeriods(m)}, minmax(0, 1fr))">${tabs}</div>
      <div class="sv-band"><span style="background:${cA}"></span><span style="background:${cB}"></span></div>
    </header>
    <div class="sv-body">
      <div class="sv-main">
        ${pcHtml}
        ${suspHtml}
        <div class="sv-card sv-timeline">${rows || '<div class="sv-empty">Aucune action pour le moment</div>'}</div>
      </div>
      <aside class="sv-side">
        ${stats}
        <div class="sv-card sv-info">
          <span class="sv-info-title">Infos du match</span>
          ${when ? `<div><span class="hint">Date</span><b>${esc(when)}</b></div>` : ''}
          ${m.info?.venue ? `<div><span class="hint">Lieu</span><b>${esc(m.info.venue)}</b></div>` : ''}
          <div><span class="hint">Format</span><b>${esc((M.formatOf(m).indoor ? 'Indoor ' : 'Outdoor ') + M.formatOf(m).label)}</b></div>
          <div><span class="hint">Direct</span><b>${ui.connected ? 'Mise à jour en temps réel' : 'Reconnexion…'}</b></div>
        </div>
        <div class="foot">${esc(foot)}${foot ? '<br>' : ''}${ui.connected ? 'Mise à jour en temps réel' : 'Reconnexion…'} · lecture seule</div>
      </aside>
    </div>
  `;
}

// MARK: - Démarrage

connect();
load();
setInterval(load, 30000);
setInterval(() => { if (ui.snap) render(); }, 500);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') load(); });
