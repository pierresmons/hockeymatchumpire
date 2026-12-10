// suivi.js
// Page de suivi en direct pour les parents (lecture seule, sans compte).
// Elle reçoit une version du match sans noms (numéros uniquement) :
//  - au chargement et toutes les 30 s depuis la base (fonction get_shared_match),
//  - instantanément par diffusion en direct quand l'arbitre saisit quelque chose.
// Le chrono est recalculé ici à partir de l'heure de départ envoyée par l'arbitre.

import * as M from './model.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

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

// MARK: - Rendu

function logo(url) {
  return url ? `<img class="logo" src="${esc(url)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : '';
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
  const score = M.currentScore(m);
  const finished = M.isMatchFinished(m);
  const notStarted = M.isNotStarted(m) && !m.events.length;

  let pill;
  if (finished) pill = '<span class="pill local">TERMINÉ</span>';
  else if (m.clockIsRunning) pill = '<span class="pill red"><span class="dot"></span>EN DIRECT</span>';
  else if (notStarted) pill = '<span class="pill local">À VENIR</span>';
  else pill = '<span class="pill warn">PAUSE</span>';

  const periods = M.scorePerPeriod(m).map((p, i) => {
    const cls = i === m.clockPeriodIndex && !finished ? 'cur' : (i > m.clockPeriodIndex ? 'fut' : '');
    return `<span class="${cls}">${p.label}${i > m.clockPeriodIndex ? '' : ` · ${p.a}-${p.b}`}</span>`;
  }).join('');

  // PC en cours
  let pcHtml = '';
  if (s.showPC && s.pcEnd && s.pcEnd > now) {
    const lastPC = M.sortedEventsNewestFirst(m).find((e) => e.type === 'penaltyCorner');
    const team = lastPC ? M.teamName(m, lastPC.teamId) : '';
    pcHtml = `<div class="info pc">Penalty corner${team ? ' pour ' + esc(team) : ''}</div>`;
  }

  // Stats PC / strokes
  let statsHtml = '';
  if (s.showPC) {
    const pcs = M.currentPCs(m);
    const st = M.currentStrokes(m);
    statsHtml = `<div class="row2">
      <div class="stat"><span>Penalty corners</span><b class="num">${pcs.a} – ${pcs.b}</b></div>
      <div class="stat"><span>Strokes</span><b class="num">${st.a} – ${st.b}</b></div>
    </div>`;
  }

  // Suspensions en cours
  let suspHtml = '';
  if (s.showCards) {
    suspHtml = M.activeSuspensions(m, now).map((x) => {
      const cls = x.type === 'cardGreen' ? 'cb-green' : x.type === 'cardYellow' ? 'cb-yellow' : 'cb-red';
      const who = `${M.teamName(m, x.teamId)} ${M.playerNumberLabel(m, x.teamId, x.playerId)}`.trim();
      const rem = x.remainingSeconds == null ? 'exclu' : M.formatMMSS(x.remainingSeconds);
      return `<div class="susp ${cls}"><span class="chip"></span><span>${esc(who)}${x.type === 'cardRed' ? '' : ' suspendu'}</span><span class="rem num">${rem}</span></div>`;
    }).join('');
  }

  // Fil du match
  const feed = M.sortedEventsNewestFirst(m).map((e) => {
    const num = M.playerNumberLabel(m, e.teamId, e.playerId);
    const title = e.type === 'goal' ? `But${num ? ' ' + num : ''}`
      : e.type.startsWith('card') ? `${M.eventTitle(e)}${num ? ' ' + num : ''}`
      : M.eventTitle(e);
    const bold = e.type === 'goal' ? 'font-weight:700' : '';
    return `<div class="it" style="${bold}"><span class="t num">${esc(M.eventTimeLabel(m, e))}</span><span class="what">${esc(title)}</span><span>${esc(M.teamName(m, e.teamId))}</span></div>`;
  }).join('');

  app.innerHTML = `
    <div class="topbar">
      <span class="brand">HockeyMatch</span>
      ${pill}
    </div>

    <div class="board">
      ${m.info?.pool ? `<div class="meta">${esc(m.info.pool.replace(/ (Indoor|Outdoor)/, ''))}</div>` : ''}
      <div class="line">
        <span class="tn">${logo(m.info?.logoA)}${esc(m.teamA.name)}</span>
        <span class="sc num">${score.a} – ${score.b}</span>
        <span class="tn">${logo(m.info?.logoB)}${esc(m.teamB.name)}</span>
      </div>
      <div class="clk">
        <span class="pb">${M.periodLabel(m)}</span>
        <span class="ct num">${M.formatMMSS(M.displayedSeconds(m, now))}</span>
      </div>
      <div class="periods" style="grid-template-columns: repeat(${M.totalPeriods(m)}, minmax(0, 1fr))">${periods}</div>
    </div>

    ${pcHtml}
    ${statsHtml}
    ${suspHtml}

    <div class="section-title">Fil du match</div>
    <div class="tl">${feed || '<div class="it">Aucune action pour le moment</div>'}</div>

    ${m.info?.venue ? `<div class="foot">${esc(m.info.venue)}</div>` : ''}
    <div class="foot">${ui.connected ? 'Mise à jour en temps réel' : 'Reconnexion…'} · lecture seule</div>
  `;
}

// MARK: - Démarrage

connect();
load();
setInterval(load, 30000);
setInterval(() => { if (ui.snap) render(); }, 500);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') load(); });
