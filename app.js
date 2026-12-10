// app.js
// HockeyMatchManager web — écrans et interactions.
// Équivalent de MatchesHomeView, NewMatchView, LiveMatchView et des sheets associées.

import * as M from './model.js';

const app = document.getElementById('app');
const sheetRoot = document.getElementById('sheet');
const toastEl = document.getElementById('toast');

let matches = M.loadMatches();

const ui = {
  route: { view: 'home' },
  sheet: null,          // feuille ouverte : { kind, ... }
  draft: null,          // brouillon "Nouveau match"
  pcEnd: null,          // fin du chrono PC (ms)
  periodAlerted: false, // alerte fin de période déjà jouée
  alertedCards: new Set(),
  tickTimer: null,
  wakeLock: null,
  lastScoresHtml: '',
};

// MARK: - Utilitaires

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function save() {
  if (!M.saveMatches(matches)) toast('Erreur de sauvegarde sur cet appareil');
}

function currentMatch() {
  return ui.route.view === 'live' ? matches.find((m) => m.id === ui.route.id) : null;
}

let toastTimer = null;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

const ICON = {
  back: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
  plus: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  share: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7"/><path d="M16 6l-4-4-4 4"/><path d="M12 2v13"/></svg>',
  trash: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>',
  flag: '<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#0B6E4F" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 22V4"/><path d="M4 4h13l-2 4 2 4H4"/></svg>',
};

// MARK: - Alertes (son, vibration, écran allumé)

const Alerts = {
  ctx: null,
  unlock() {
    if (!this.ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (C) this.ctx = new C();
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  },
  beep(freq, start, dur) {
    const c = this.ctx;
    if (!c) return;
    const t0 = c.currentTime + start;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.6, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(c.destination);
    o.start(t0);
    o.stop(t0 + dur + 0.05);
  },
  periodEnd() {
    [0, 0.6, 1.2].forEach((t) => this.beep(880, t, 0.45));
    navigator.vibrate?.([400, 200, 400, 200, 400]);
    toast('Fin de période');
  },
  cardEnd() {
    [0, 0.25].forEach((t) => this.beep(1320, t, 0.15));
    navigator.vibrate?.([150, 100, 150]);
    toast('Fin de suspension');
  },
};

// Safari n'autorise le son qu'après un geste de l'utilisateur
document.addEventListener('pointerdown', () => Alerts.unlock(), { capture: true });

async function keepScreenOn() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible' && !ui.wakeLock) {
      ui.wakeLock = await navigator.wakeLock.request('screen');
      ui.wakeLock.addEventListener('release', () => { ui.wakeLock = null; });
    }
  } catch { /* non supporté ou refusé : pas bloquant */ }
}

function releaseScreen() {
  ui.wakeLock?.release?.();
  ui.wakeLock = null;
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && ui.route.view === 'live') {
    keepScreenOn();
    tick();
  }
  if (document.visibilityState === 'hidden') save();
});

// MARK: - Navigation

function parseRoute() {
  const h = location.hash || '#/';
  if (h.startsWith('#/match/')) return { view: 'live', id: decodeURIComponent(h.slice(8)) };
  if (h === '#/new') return { view: 'new' };
  return { view: 'home' };
}

function go(hash) {
  if (location.hash === hash) onRoute();
  else location.hash = hash;
}

function onRoute() {
  leaveLive();
  ui.route = parseRoute();
  ui.sheet = null;
  if (ui.route.view === 'live' && !currentMatch()) { go('#/'); return; }
  if (ui.route.view === 'new' && !ui.draft) ui.draft = M.newMatchDraft();
  render();
  if (ui.route.view === 'live') enterLive();
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', onRoute);

// MARK: - Rendu principal

function render() {
  if (ui.route.view === 'home') app.innerHTML = homeView();
  else if (ui.route.view === 'new') app.innerHTML = newMatchView();
  else if (ui.route.view === 'live') {
    const m = currentMatch();
    app.innerHTML = m ? liveView(m) : '';
    ui.lastScoresHtml = '';
    if (m) updateLiveDynamic(m, Date.now());
  }
  renderSheet();
}

// MARK: - Écran Matchs

function homeView() {
  const list = [...matches].sort((a, b) => b.createdAt - a.createdAt);
  const rows = list.map((m) => {
    const s = M.currentScore(m);
    let status;
    if (M.isMatchFinished(m)) status = 'Terminé';
    else if (M.isNotStarted(m)) status = 'Non commencé';
    else status = `${M.periodLabel(m)} ${M.formatMMSS(M.displayedSeconds(m))}`;
    const date = new Date(m.createdAt).toLocaleString('fr-BE', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    return `
      <div class="match-row">
        <a href="#/match/${esc(m.id)}">
          <span class="teams">${esc(m.teamA.name)} vs ${esc(m.teamB.name)}</span>
          <span class="meta"><b class="num">${s.a} – ${s.b}</b> · <span class="num">${esc(status)}</span></span>
          <span class="date">${esc(date)}</span>
        </a>
        <button class="del" data-action="ask-delete" data-id="${esc(m.id)}" aria-label="Supprimer le match">${ICON.trash}</button>
      </div>`;
  }).join('');

  return `
    <div class="topbar">
      <div class="side"></div>
      <h1>Matchs</h1>
      <div class="side right"><button class="iconbtn" data-action="new" aria-label="Nouveau match">${ICON.plus}</button></div>
    </div>
    ${list.length ? rows : '<div class="empty"><b>Aucun match</b>Appuie sur + pour créer un match.</div>'}
  `;
}

// MARK: - Écran Nouveau match

function newMatchView() {
  const d = ui.draft;
  return `
    <div class="topbar">
      <div class="side"><button class="linkbtn" data-action="cancel-new">Annuler</button></div>
      <h1>Nouveau match</h1>
      <div class="side right"><button class="linkbtn bold" id="create-btn" data-action="create" ${M.draftIsValid(d) ? '' : 'disabled'}>Créer</button></div>
    </div>

    <div class="section">
      <div class="section-title">Format</div>
      <div class="panel">
        <div class="seg" role="group" aria-label="Format du match">
          <button data-action="set-format" data-v="halves35" class="${d.format === 'halves35' ? 'on' : ''}">2×35</button>
          <button data-action="set-format" data-v="quarters175" class="${d.format === 'quarters175' ? 'on' : ''}">4×17:30</button>
        </div>
        <div class="stepper">
          <span class="val">Jaune par défaut : <b class="num" id="yellow-val">${M.formatMMSS(d.yellowDefaultSeconds)}</b></span>
          <span class="ctrl">
            <button data-action="draft-yellow" data-d="-30" aria-label="Moins 30 secondes">−</button>
            <button data-action="draft-yellow" data-d="30" aria-label="Plus 30 secondes">+</button>
          </span>
        </div>
      </div>
    </div>

    ${teamSection('A', 'Équipe A', d.teamAName)}
    ${teamSection('B', 'Équipe B', d.teamBName)}
  `;
}

function teamSection(key, label, name) {
  return `
    <div class="section">
      <div class="section-title">${label}</div>
      <div class="panel">
        <label class="hint" for="team-${key}">Nom de l'équipe</label>
        <input class="input" id="team-${key}" data-field="team${key}Name" value="${esc(name)}" placeholder="Nom équipe ${key}" autocomplete="off">
        <div class="hint"><b id="count-${key}">${ui.draft.selections[key].length}</b>/${M.MAX_PLAYERS} joueurs · tap = sélectionner · appui long = nom / rôle</div>
        <div class="grid" id="grid-${key}">${gridCells(key)}</div>
      </div>
    </div>`;
}

function gridCells(key) {
  const sels = ui.draft.selections[key];
  const cap = sels.length >= M.MAX_PLAYERS;
  let html = '';
  for (let n = 1; n <= 99; n++) {
    const s = sels.find((x) => x.number === n);
    const cls = s ? 'on' : (cap ? 'off' : '');
    let role = '';
    if (s && (s.isGK || s.isCaptain)) role = s.isGK && s.isCaptain ? 'GK·C' : (s.isGK ? 'GK' : 'C');
    html += `<button class="cell ${cls}" data-num="${n}" data-team="${key}" aria-pressed="${s ? 'true' : 'false'}">
      <span>${n}</span>${s && s.name ? `<span class="nm">${esc(s.name)}</span>` : ''}${role ? `<span class="role">${role}</span>` : ''}
    </button>`;
  }
  return html;
}

function refreshGrid(key) {
  const g = document.getElementById('grid-' + key);
  if (g) { const top = g.scrollTop; g.innerHTML = gridCells(key); g.scrollTop = top; }
  const c = document.getElementById('count-' + key);
  if (c) c.textContent = ui.draft.selections[key].length;
  refreshCreateButton();
}

function refreshCreateButton() {
  const b = document.getElementById('create-btn');
  if (b) b.disabled = !M.draftIsValid(ui.draft);
}

function toggleNumber(key, n) {
  const sels = ui.draft.selections[key];
  const i = sels.findIndex((x) => x.number === n);
  if (i >= 0) sels.splice(i, 1);
  else {
    if (sels.length >= M.MAX_PLAYERS) { toast(`Maximum ${M.MAX_PLAYERS} joueurs`); return; }
    sels.push({ number: n, isGK: false, isCaptain: false, name: '' });
    sels.sort((a, b) => a.number - b.number);
  }
  refreshGrid(key);
}

function openPlayerEditor(key, n) {
  const sels = ui.draft.selections[key];
  let s = sels.find((x) => x.number === n);
  if (!s) {
    if (sels.length >= M.MAX_PLAYERS) { toast(`Maximum ${M.MAX_PLAYERS} joueurs`); return; }
    s = { number: n, isGK: false, isCaptain: false, name: '' };
    sels.push(s);
    sels.sort((a, b) => a.number - b.number);
    refreshGrid(key);
  }
  const role = s.isGK && s.isCaptain ? 'gkc' : s.isGK ? 'gk' : s.isCaptain ? 'c' : 'none';
  ui.sheet = { kind: 'player-edit', key, number: n, name: s.name || '', role };
  renderSheet();
}

// Appui court / appui long sur la grille de numéros
let press = null;
document.addEventListener('pointerdown', (e) => {
  const cell = e.target.closest('[data-num]');
  if (!cell) return;
  press = { cell, x: e.clientX, y: e.clientY, fired: false };
  press.timer = setTimeout(() => {
    if (!press) return;
    press.fired = true;
    navigator.vibrate?.(15);
    openPlayerEditor(cell.dataset.team, Number(cell.dataset.num));
  }, 450);
});
document.addEventListener('pointermove', (e) => {
  if (press && (Math.abs(e.clientX - press.x) > 10 || Math.abs(e.clientY - press.y) > 10)) {
    clearTimeout(press.timer);
    press = null;
  }
});
document.addEventListener('pointerup', (e) => {
  if (!press) return;
  clearTimeout(press.timer);
  const same = e.target.closest('[data-num]') === press.cell;
  if (!press.fired && same) {
    const c = press.cell;
    if (!c.classList.contains('off')) toggleNumber(c.dataset.team, Number(c.dataset.num));
    else toast(`Maximum ${M.MAX_PLAYERS} joueurs`);
  }
  press = null;
});
document.addEventListener('pointercancel', () => { if (press) clearTimeout(press.timer); press = null; });
document.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-num]')) e.preventDefault(); });

document.addEventListener('input', (e) => {
  const f = e.target.dataset?.field;
  if (f && ui.draft) {
    ui.draft[f] = e.target.value;
    refreshCreateButton();
  }
  if (e.target.id === 'player-name' && ui.sheet?.kind === 'player-edit') ui.sheet.name = e.target.value;
});

// MARK: - Écran Match en direct

function liveView(m) {
  const finished = M.isMatchFinished(m);
  const last = M.isLastPeriod(m);
  return `
    <div class="topbar">
      <div class="side"><a class="linkbtn" href="#/">${ICON.back} Matchs</a></div>
      <h1>Match</h1>
      <div class="side right"><button class="iconbtn" data-action="share-match" aria-label="Partager le match">${ICON.share}</button></div>
    </div>

    <div class="subtitle">
      <span class="teams">${esc(m.teamA.name)} vs ${esc(m.teamB.name)}</span>
      <span class="pill local">Sur cet appareil</span>
    </div>

    ${finished ? '<div class="banner-finished">Match terminé</div>' : ''}

    <div class="pc-banner" id="pc-banner" hidden>
      <span class="txt num" id="pc-text">PC</span>
      <button data-action="pc-close" aria-label="Fermer le chrono PC">✕</button>
    </div>

    <div class="clock-wrap">
      <span class="period-badge">${M.periodLabel(m)}</span>
      <div class="clock-row">
        <button class="round" data-action="sec" data-d="-10" aria-label="Retirer 10 secondes">-10</button>
        <span class="clock num" id="clock">${M.formatMMSS(M.displayedSeconds(m))}</span>
        <button class="round" data-action="sec" data-d="10" aria-label="Ajouter 10 secondes">+10</button>
      </div>
    </div>

    <div class="controls">
      <button class="btn primary" data-action="toggle-clock" ${finished ? 'disabled' : ''}>${m.clockIsRunning ? 'Pause' : 'Start'}</button>
      <button class="btn outline" data-action="next-period" ${last ? 'disabled' : ''}>${last ? 'Fin' : 'Période +'}</button>
    </div>

    <div class="row2" id="scores"></div>

    <div class="row2">
      <button class="btn primary big" data-action="goal" data-team="A">But ${esc(m.teamA.name)}</button>
      <button class="btn primary big" data-action="goal" data-team="B">But ${esc(m.teamB.name)}</button>
    </div>

    <div class="row3">
      <button class="btn" data-action="team-event" data-type="penaltyCorner">PC</button>
      <button class="btn" data-action="team-event" data-type="stroke">Stroke</button>
      <button class="btn" data-action="card">Carton</button>
    </div>

    <div class="row2">
      <button class="btn grey" data-action="timeline">Timeline</button>
      <button class="btn grey" data-action="report">Rapport</button>
    </div>

    <button class="btn danger block" data-action="undo-ask">Annuler le dernier événement</button>
  `;
}

function scoresHtml(m, now) {
  const s = M.currentScore(m);
  const pcs = M.currentPCs(m);
  const str = M.currentStrokes(m);
  const susp = M.activeSuspensions(m, now);
  return scoreBox(m, m.teamA, s.a, pcs.a, str.a, susp.filter((x) => x.teamId === m.teamA.id))
       + scoreBox(m, m.teamB, s.b, pcs.b, str.b, susp.filter((x) => x.teamId === m.teamB.id));
}

function scoreBox(m, team, score, pcs, strokes, suspensions) {
  const goals = M.goalHistory(m, team.id);
  const visible = goals.slice(-5);
  const hidden = goals.length - visible.length;
  let goalsHtml = '';
  if (goals.length) {
    goalsHtml = `<div class="sep goals">
      ${hidden > 0 ? `<span class="more">+${hidden} but${hidden > 1 ? 's' : ''} (Timeline)</span>` : ''}
      ${visible.map((g) => `<div class="g"><span class="num">${esc(g.timeLabel)}</span><span>${esc(g.scorerLabel)}</span></div>`).join('')}
    </div>`;
  }
  const cards = suspensions.map((x) => {
    const cls = x.type === 'cardGreen' ? 'cb-green' : x.type === 'cardYellow' ? 'cb-yellow' : 'cb-red';
    const num = M.playerNumberLabel(m, x.teamId, x.playerId);
    const rem = x.remainingSeconds == null ? '∞' : M.formatMMSS(x.remainingSeconds);
    return `<div class="cardbadge ${cls}"><span class="chip"></span><b>${esc(num)}</b><span class="rem num">${rem}</span></div>`;
  }).join('');

  return `
    <div class="score-box">
      <span class="tname">${esc(team.name)}</span>
      <span class="score num">${score}</span>
      ${goalsHtml}
      <div class="sep stats"><span>PC <b class="num">${pcs}</b></span><span>STR <b class="num">${strokes}</b></span></div>
      ${cards ? `<div class="sep" style="display:flex;flex-direction:column;gap:4px">${cards}</div>` : ''}
    </div>`;
}

// Mise à jour légère (toutes les 250 ms) : on ne remplace jamais les boutons ici,
// sinon un tap en cours peut être perdu.
function updateLiveDynamic(m, now) {
  const clock = document.getElementById('clock');
  if (clock) clock.textContent = M.formatMMSS(M.displayedSeconds(m, now));

  const banner = document.getElementById('pc-banner');
  if (banner) {
    const remaining = ui.pcEnd ? Math.ceil((ui.pcEnd - now) / 1000) : 0;
    if (remaining > 0) {
      banner.hidden = false;
      document.getElementById('pc-text').textContent = `PC · ${remaining} s`;
    } else {
      ui.pcEnd = null;
      banner.hidden = true;
    }
  }

  const scores = document.getElementById('scores');
  if (scores) {
    const html = scoresHtml(m, now);
    if (html !== ui.lastScoresHtml) {
      scores.innerHTML = html;
      ui.lastScoresHtml = html;
    }
  }
}

function tick() {
  const m = currentMatch();
  if (!m) return;
  const now = Date.now();

  if (M.clampPeriodEnd(m, now)) {
    save();
    if (!ui.periodAlerted) {
      ui.periodAlerted = true;
      Alerts.periodEnd();
      if (M.isLastPeriod(m)) ui.sheet = { kind: 'end' };
    }
    render();
    return;
  }

  // Fin de suspension (vert / jaune)
  for (const id of M.finishedTimedCardIds(m, now)) {
    if (!ui.alertedCards.has(id)) {
      ui.alertedCards.add(id);
      Alerts.cardEnd();
    }
  }

  updateLiveDynamic(m, now);
}

function enterLive() {
  const m = currentMatch();
  if (!m) return;
  ui.pcEnd = null;
  ui.periodAlerted = false;
  ui.alertedCards = new Set(M.finishedTimedCardIds(m)); // pas d'alerte pour les cartons déjà terminés
  clearInterval(ui.tickTimer);
  ui.tickTimer = setInterval(tick, 250);
  keepScreenOn();
  tick();
}

function leaveLive() {
  clearInterval(ui.tickTimer);
  ui.tickTimer = null;
  releaseScreen();
}

// MARK: - Feuilles (sheets)

function renderSheet() {
  const s = ui.sheet;
  if (!s) { sheetRoot.innerHTML = ''; return; }
  const m = currentMatch();
  let body = '';

  switch (s.kind) {
    case 'confirm':
      body = `
        <h2 style="padding-top:12px">${esc(s.title)}</h2>
        <button class="btn danger block" style="height:48px" data-action="${s.action}" data-id="${esc(s.id || '')}">${esc(s.confirmLabel)}</button>
        <button class="btn block" data-action="close-sheet">Fermer</button>`;
      break;

    case 'player-edit': {
      const roles = [['none', 'Aucun'], ['gk', 'GK'], ['c', 'C'], ['gkc', 'GK + C']];
      body = `
        <div class="topbar">
          <div class="side"><button class="linkbtn" data-action="close-sheet">Annuler</button></div>
          <h1>Joueur #${s.number}</h1>
          <div class="side right"><button class="linkbtn bold" data-action="player-save">OK</button></div>
        </div>
        <div class="panel">
          <label class="hint" for="player-name">Nom du joueur (optionnel, jamais visible par les parents)</label>
          <input class="input" id="player-name" value="${esc(s.name)}" placeholder="Laisser vide pour « #${s.number} »" autocomplete="off">
          <div class="hint">Rôle</div>
          <div class="seg" role="group" aria-label="Rôle">
            ${roles.map(([v, l]) => `<button data-action="player-role" data-v="${v}" class="${s.role === v ? 'on' : ''}">${l}</button>`).join('')}
          </div>
        </div>`;
      break;
    }

    case 'picker': {
      const team = s.team === 'A' ? m.teamA : m.teamB;
      body = `
        <div class="topbar">
          <div class="side"><button class="linkbtn" data-action="close-sheet">Annuler</button></div>
          <h1>${esc(s.title)}</h1>
          <div class="side right"></div>
        </div>
        <div class="hint" style="text-align:center">${esc(team.name)}</div>
        <div class="players">
          ${[...team.players].sort((a, b) => a.number - b.number).map((p) => {
            const tag = [p.isGK ? 'GK' : '', p.isCaptain ? 'C' : ''].filter(Boolean).join('·');
            const small = [p.name, tag].filter(Boolean).join(' · ');
            return `<button class="pbtn" data-action="pick" data-id="${esc(p.id)}"><span class="n">${p.number}</span>${small ? `<span class="s">${esc(small)}</span>` : ''}</button>`;
          }).join('')}
        </div>
        <button class="btn block" data-action="pick" data-id="">Sans joueur</button>`;
      break;
    }

    case 'team':
      body = `
        <div class="topbar">
          <div class="side"><button class="linkbtn" data-action="close-sheet">Annuler</button></div>
          <h1>${esc(s.title)}</h1>
          <div class="side right"></div>
        </div>
        <div class="team-choice">
          <button class="btn primary" data-action="team-choose" data-team="A">${esc(m.teamA.name)}</button>
          <button class="btn primary" data-action="team-choose" data-team="B">${esc(m.teamB.name)}</button>
        </div>`;
      break;

    case 'card': {
      const team = s.team === 'A' ? m.teamA : s.team === 'B' ? m.teamB : null;
      const types = [['cardGreen', 'Vert'], ['cardYellow', 'Jaune'], ['cardRed', 'Rouge']];
      body = `
        <div class="topbar">
          <div class="side"><button class="linkbtn" data-action="close-sheet">Annuler</button></div>
          <h1>Carton</h1>
          <div class="side right"><button class="linkbtn bold" data-action="card-save" ${s.team ? '' : 'disabled'}>Enregistrer</button></div>
        </div>
        <div class="section-title">Équipe</div>
        <div class="seg">
          <button data-action="card-team" data-team="A" class="${s.team === 'A' ? 'on' : ''}">${esc(m.teamA.name)}</button>
          <button data-action="card-team" data-team="B" class="${s.team === 'B' ? 'on' : ''}">${esc(m.teamB.name)}</button>
        </div>
        <div class="section-title">Type de carton</div>
        <div class="seg">
          ${types.map(([v, l]) => `<button data-action="card-type" data-v="${v}" class="${s.type === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        ${s.type === 'cardYellow' ? `
          <div class="panel stepper">
            <span class="val">Durée : <b class="num">${M.formatMMSS(s.duration)}</b></span>
            <span class="ctrl">
              <button data-action="card-dur" data-d="-30" aria-label="Moins 30 secondes">−</button>
              <button data-action="card-dur" data-d="30" aria-label="Plus 30 secondes">+</button>
            </span>
          </div>` : ''}
        ${team ? `
          <div class="section-title">Joueur (optionnel)</div>
          <div class="players">
            ${[...team.players].sort((a, b) => a.number - b.number).map((p) => `
              <button class="pbtn ${s.playerId === p.id ? 'on' : ''}" data-action="card-player" data-id="${esc(p.id)}">
                <span class="n">${p.number}</span>${p.name ? `<span class="s">${esc(p.name)}</span>` : ''}
              </button>`).join('')}
          </div>` : ''}`;
      break;
    }

    case 'timeline': {
      const items = M.sortedEventsNewestFirst(m).map((e) => {
        const valid = M.isValidEvent(e);
        const color = { goal: '#0B6E4F', cardGreen: '#1E9E55', cardYellow: '#E0B100', cardRed: '#D3392C', penaltyCorner: '#E07A1F', stroke: '#5C6763' }[e.type] || '#C9D2CE';
        const who = [M.teamName(m, e.teamId), M.playerLabel(m, e.teamId, e.playerId)].filter(Boolean).join(' · ');
        let extra = '';
        if (e.type === 'cardGreen' || e.type === 'cardYellow') extra = ` (${M.formatMMSS(M.cardDuration(m, e))})`;
        return `<div class="it ${valid ? '' : 'void'}">
          <span class="dot" style="background:${color}"></span>
          <span class="t num">${esc(M.eventTimeLabel(m, e))}</span>
          <span class="what">${esc(M.eventTitle(e) + extra)}${valid ? '' : ' · annulé'}${who ? `<small>${esc(who)}</small>` : ''}</span>
        </div>`;
      }).join('');
      body = `
        <div class="topbar">
          <div class="side"></div>
          <h1>Timeline</h1>
          <div class="side right"><button class="linkbtn bold" data-action="close-sheet">OK</button></div>
        </div>
        <div class="tl">${items || '<div class="it">Aucun événement</div>'}</div>`;
      break;
    }

    case 'report':
      body = `
        <div class="topbar">
          <div class="side"></div>
          <h1>Rapport</h1>
          <div class="side right"><button class="linkbtn bold" data-action="close-sheet">OK</button></div>
        </div>
        <pre class="report">${esc(M.reportText(m))}</pre>
        <div class="row2">
          <button class="btn primary" data-action="copy-report">Copier</button>
          <button class="btn outline" data-action="share-report">Partager…</button>
        </div>
        <div class="hint" style="text-align:center">Le rapport PDF arrive à l'étape 4.</div>`;
      break;

    case 'end': {
      const sc = M.currentScore(m);
      body = `
        <div class="end-sheet" style="display:flex;flex-direction:column;gap:14px;padding-top:16px">
          <div>${ICON.flag}</div>
          <div class="final">${esc(m.teamA.name)}  <span class="num">${sc.a} – ${sc.b}</span>  ${esc(m.teamB.name)}</div>
          <div class="hint">Match terminé</div>
          <button class="btn primary block" style="height:50px" data-action="report">Voir le rapport</button>
          <button class="btn block" data-action="close-sheet">Fermer</button>
        </div>`;
      break;
    }
  }

  if (!sheetRoot.firstChild) ui.sheetOpenedAt = Date.now();
  sheetRoot.innerHTML = `<div class="backdrop" data-action="close-sheet"></div><div class="sheet" role="dialog" aria-modal="true">${body}</div>`;
}

// MARK: - Actions

const actions = {
  // Liste
  'new': () => { ui.draft = M.newMatchDraft(); go('#/new'); },
  'ask-delete': (d) => {
    ui.sheet = { kind: 'confirm', title: 'Supprimer ce match ?', confirmLabel: 'Supprimer', action: 'confirm-delete', id: d.id };
    renderSheet();
  },
  'confirm-delete': (d) => {
    matches = matches.filter((m) => m.id !== d.id);
    save();
    ui.sheet = null;
    render();
  },

  // Nouveau match
  'cancel-new': () => { ui.draft = null; go('#/'); },
  'set-format': (d) => { ui.draft.format = d.v; render(); },
  'draft-yellow': (d) => {
    ui.draft.yellowDefaultSeconds = Math.min(900, Math.max(60, ui.draft.yellowDefaultSeconds + Number(d.d)));
    document.getElementById('yellow-val').textContent = M.formatMMSS(ui.draft.yellowDefaultSeconds);
  },
  'create': () => {
    if (!M.draftIsValid(ui.draft)) return;
    const m = M.createMatchFromDraft(ui.draft);
    matches.push(m);
    save();
    ui.draft = null;
    go('#/');
  },
  'player-role': (d) => { ui.sheet.role = d.v; renderSheet(); },
  'player-save': () => {
    const s = ui.sheet;
    const sels = ui.draft.selections[s.key];
    const isGK = s.role === 'gk' || s.role === 'gkc';
    const isCaptain = s.role === 'c' || s.role === 'gkc';
    if (isCaptain) sels.forEach((x) => { x.isCaptain = false; }); // un seul capitaine par équipe
    const p = sels.find((x) => x.number === s.number);
    if (p) { p.name = s.name.trim(); p.isGK = isGK; p.isCaptain = isCaptain; }
    ui.sheet = null;
    renderSheet();
    refreshGrid(s.key);
  },

  // Chrono
  'toggle-clock': () => {
    const m = currentMatch();
    if (m.clockIsRunning) M.pauseClock(m);
    else if (M.startClock(m)) ui.periodAlerted = false;
    save();
    render();
  },
  'sec': (d) => { const m = currentMatch(); M.addManualSeconds(m, Number(d.d)); save(); tick(); },
  'next-period': () => {
    const m = currentMatch();
    if (M.nextPeriod(m)) {
      ui.periodAlerted = false;
      ui.alertedCards = new Set(M.finishedTimedCardIds(m));
    }
    save();
    render();
  },

  // Événements
  'goal': (d) => { ui.sheet = { kind: 'picker', team: d.team, title: 'Buteur', purpose: 'goal' }; renderSheet(); },
  'pick': (d) => {
    const m = currentMatch();
    const s = ui.sheet;
    const team = s.team === 'A' ? m.teamA : m.teamB;
    if (s.purpose === 'goal') {
      M.addEvent(m, 'goal', { teamId: team.id, playerId: d.id || null });
      save();
      toast(`But ${team.name}`);
    }
    ui.sheet = null;
    renderSheet();
    tick();
  },
  'team-event': (d) => {
    ui.sheet = { kind: 'team', type: d.type, title: d.type === 'penaltyCorner' ? 'Penalty Corner' : 'Stroke' };
    renderSheet();
  },
  'team-choose': (d) => {
    const m = currentMatch();
    const team = d.team === 'A' ? m.teamA : m.teamB;
    const type = ui.sheet.type;
    M.addEvent(m, type, { teamId: team.id });
    if (type === 'penaltyCorner') ui.pcEnd = Date.now() + M.PC_TIMER_SECONDS * 1000;
    save();
    ui.sheet = null;
    renderSheet();
    tick();
  },
  'pc-close': () => { ui.pcEnd = null; tick(); },
  'card': () => {
    const m = currentMatch();
    ui.sheet = { kind: 'card', team: null, type: 'cardYellow', duration: m.yellowDefaultSeconds, playerId: null };
    renderSheet();
  },
  'card-team': (d) => { ui.sheet.team = d.team; ui.sheet.playerId = null; renderSheet(); },
  'card-type': (d) => { ui.sheet.type = d.v; renderSheet(); },
  'card-dur': (d) => { ui.sheet.duration = Math.min(900, Math.max(60, ui.sheet.duration + Number(d.d))); renderSheet(); },
  'card-player': (d) => { ui.sheet.playerId = ui.sheet.playerId === d.id ? null : d.id; renderSheet(); },
  'card-save': () => {
    const m = currentMatch();
    const s = ui.sheet;
    if (!s.team) return;
    const team = s.team === 'A' ? m.teamA : m.teamB;
    M.addEvent(m, s.type, {
      teamId: team.id,
      playerId: s.playerId,
      durationSeconds: s.type === 'cardYellow' ? s.duration : null,
    });
    save();
    ui.sheet = null;
    renderSheet();
    tick();
  },

  // Annulation
  'undo-ask': () => {
    ui.sheet = { kind: 'confirm', title: 'Annuler le dernier événement ?', confirmLabel: "Annuler l'événement", action: 'undo-confirm' };
    renderSheet();
  },
  'undo-confirm': () => {
    const m = currentMatch();
    const e = M.undoLastEvent(m);
    save();
    ui.sheet = null;
    renderSheet();
    if (e) toast(`Annulé : ${M.eventTitle(e)}`);
    tick();
  },

  // Timeline / rapport
  'timeline': () => { ui.sheet = { kind: 'timeline' }; renderSheet(); },
  'report': () => { ui.sheet = { kind: 'report' }; renderSheet(); },
  'copy-report': async () => {
    try {
      await navigator.clipboard.writeText(M.reportText(currentMatch()));
      toast('Rapport copié');
    } catch {
      toast('Copie impossible sur ce navigateur');
    }
  },
  'share-report': async () => {
    const m = currentMatch();
    const text = M.reportText(m);
    if (navigator.share) {
      try { await navigator.share({ title: `${m.teamA.name} vs ${m.teamB.name}`, text }); } catch { /* annulé */ }
    } else {
      actions['copy-report']();
    }
  },

  // Partage spectateurs (étape 3)
  'share-match': () => toast('Le partage avec les parents arrive à l’étape 3'),

  'close-sheet': () => { ui.sheet = null; renderSheet(); },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  // Après un appui long, iOS envoie parfois un "click" sur le fond de la feuille qui vient de s'ouvrir
  if (el.classList.contains('backdrop') && Date.now() - (ui.sheetOpenedAt || 0) < 500) return;
  const fn = actions[el.dataset.action];
  if (fn) {
    e.preventDefault();
    fn(el.dataset, el);
  }
});

// MARK: - Démarrage

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker', err));
}

onRoute();
