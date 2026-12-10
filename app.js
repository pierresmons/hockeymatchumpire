// app.js
// HockeyMatchManager web — écrans et interactions.
// Équivalent de MatchesHomeView, NewMatchView, LiveMatchView et des sheets associées.

import * as M from './model.js';
import * as Sync from './sync.js';
import * as Cal from './calendar.js';
import * as Colors from './colors.js';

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

/// Enregistre une modification d'un match : sur le téléphone, puis en ligne (si connecté).
function commit(m) {
  m.updatedAt = Date.now();
  save();
  Sync.matchChanged(m);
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
  calendar: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  user: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>',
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
  if (h === '#/compte') return { view: 'account' };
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
  else if (ui.route.view === 'account') app.innerHTML = accountView();
  else if (ui.route.view === 'live') {
    const m = currentMatch();
    app.innerHTML = m ? liveView(m) : '';
    ui.lastInfoA = '';
    ui.lastInfoB = '';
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
    const date = m.info?.date
      ? `${Cal.dayLabel(m.info.date)}${m.info.time ? ' · ' + m.info.time : ''} · ${m.info.pool.replace(/ (Indoor|Outdoor)/, '')}`
      : new Date(m.createdAt).toLocaleString('fr-BE', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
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
      <div class="side"><button class="iconbtn" data-action="account" aria-label="Compte et synchronisation">${ICON.user}</button></div>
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

    <button class="btn outline block import-btn" data-action="cal-open">${ICON.calendar} Choisir dans le calendrier hockey.be</button>
    ${d.info ? `
      <div class="panel info-card">
        <div class="info-teams">${logoImg(d.info.logoA)}<b>${esc(d.teamAName)}</b><span class="hint">vs</span><b>${esc(d.teamBName)}</b>${logoImg(d.info.logoB)}</div>
        <span class="hint">${esc(Cal.dayLabel(d.info.date))} · ${esc(d.info.time)}</span>
        <span class="hint">${esc(d.info.pool)}</span>
        ${d.info.venue ? `<span class="hint">${esc(d.info.venue)}</span>` : ''}
        <button class="linkbtn" style="align-self:flex-start;padding:0" data-action="draft-clear-info">Délier du calendrier (garder les équipes)</button>
      </div>` : ''}

    <div class="section">
      <div class="section-title">Format</div>
      <div class="panel">
        <div class="hint">Outdoor</div>
        <div class="seg" role="group" aria-label="Formats outdoor">
          ${M.OUTDOOR_FORMATS.map((k) => `<button data-action="set-format" data-v="${k}" class="${d.format === k ? 'on' : ''}">${M.FORMATS[k].label}</button>`).join('')}
        </div>
        <div class="hint">Indoor</div>
        <div class="seg" role="group" aria-label="Formats indoor">
          ${M.INDOOR_FORMATS.map((k) => `<button data-action="set-format" data-v="${k}" class="${d.format === k ? 'on' : ''}">${M.FORMATS[k].label}</button>`).join('')}
        </div>
        <div class="hint">${esc(M.FORMATS[d.format].hint)} · vert ${M.formatMMSS(M.FORMATS[d.format].green)} · PC ${M.FORMATS[d.format].pc} s</div>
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
        <div class="hint">Couleur de l'équipe</div>
        <div class="swatches" id="swatches-${key}">${swatches(key)}</div>
        <div class="hint"><b id="count-${key}">${ui.draft.selections[key].length}</b>/${M.MAX_PLAYERS} joueurs · tap = sélectionner · appui long = nom / rôle</div>
        <div class="grid" id="grid-${key}">${gridCells(key)}</div>
      </div>
    </div>`;
}

function draftColors() {
  const d = ui.draft;
  const auto = Colors.pickTeamColors(d.teamAName, d.teamBName);
  return { A: d.colors?.A || auto.A, B: d.colors?.B || auto.B };
}

function swatches(key) {
  const d = ui.draft;
  const current = draftColors()[key];
  const manual = !!d.colors?.[key];
  const auto = Colors.pickTeamColors(d.teamAName, d.teamBName)[key];
  const list = [{ v: '', c: auto, label: 'Auto' }, ...Colors.PRESETS.filter((c) => c !== auto).map((c) => ({ v: c, c }))];
  return list.map((o) => {
    const on = manual ? o.v === current : o.v === '';
    return `<button class="swatch ${on ? 'on' : ''}" data-action="set-color" data-team="${key}" data-v="${o.v}" style="--c:${o.c}" aria-label="${o.label ? 'Couleur automatique (logo du club)' : 'Couleur ' + o.c}" aria-pressed="${on}">${o.label ? '<span>Auto</span>' : ''}</button>`;
  }).join('');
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
    for (const k of ['A', 'B']) {
      const el = document.getElementById('swatches-' + k);
      if (el) el.innerHTML = swatches(k);
    }
  }
  if (e.target.id === 'player-name' && ui.sheet?.kind === 'player-edit') ui.sheet.name = e.target.value;
});

// MARK: - Calendrier

function logoImg(url, cls = 'logo') {
  return url ? `<img class="${cls}" src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : '';
}

function saveCalFilter() {
  try { localStorage.setItem('hmm.calfilter', JSON.stringify({ indoor: ui.sheet.indoor, cat: ui.sheet.cat })); } catch { /* rien */ }
}

async function loadCalendarSheet(force) {
  try {
    const cal = await Cal.loadCalendar(force);
    if (ui.sheet?.kind !== 'calendar') return;
    ui.sheet.items = cal.matches;
    ui.sheet.generated = cal.generated;
    if (ui.sheet.indoor == null) {
      // Saison en cours : celle qui a le plus de matchs dans les 7 jours
      const indoorCount = cal.matches.filter((m) => m.indoor).length;
      ui.sheet.indoor = indoorCount >= cal.matches.length - indoorCount;
    }
  } catch (err) {
    if (ui.sheet?.kind !== 'calendar') return;
    ui.sheet.error = navigator.onLine ? err.message : 'Pas de connexion internet.';
  }
  ui.sheet.loading = false;
  renderSheet();
}

function calendarSheetBody(s) {
  const head = `
    <div class="topbar">
      <div class="side"><button class="linkbtn" data-action="close-sheet">Annuler</button></div>
      <h1>Calendrier</h1>
      <div class="side right"></div>
    </div>`;
  if (s.loading) return head + '<div class="empty" style="padding:40px 0"><b>Chargement…</b>Lecture du calendrier hockey.be</div>';
  if (s.error) return head + `<div class="empty" style="padding:40px 0"><b>Calendrier indisponible</b>${esc(s.error)}</div><button class="btn primary block" data-action="cal-retry">Réessayer</button>`;

  const season = s.items.filter((m) => m.indoor === s.indoor);
  const cats = Cal.categoriesIn(season);
  if (s.cat !== 'Tous' && !cats.includes(s.cat)) s.cat = 'Tous';
  const visible = s.cat === 'Tous' ? season : season.filter((m) => m.category === s.cat);
  s.visible = visible;

  let lastDay = '';
  const rows = visible.map((m, i) => {
    const day = m.date !== lastDay ? `<div class="cal-day">${esc(Cal.dayLabel(m.date))}</div>` : '';
    lastDay = m.date;
    return `${day}
      <button class="cal-row" data-action="cal-pick" data-i="${i}">
        <span class="cal-time num">${esc(m.time || '–')}</span>
        <span class="cal-main">
          <span class="cal-team">${logoImg(m.logoA, 'logo sm')}${esc(m.a)}</span>
          <span class="cal-team">${logoImg(m.logoB, 'logo sm')}${esc(m.b)}</span>
          <small>${esc(m.pool.replace(/ (Indoor|Outdoor)/, ''))}${m.venue ? ' · ' + esc(Cal.shortVenue(m.venue)) : ''}</small>
        </span>
      </button>`;
  }).join('');

  const updated = s.generated ? new Date(s.generated).toLocaleString('fr-BE', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  return `${head}
    <div class="seg">
      <button data-action="cal-indoor" data-v="0" class="${s.indoor ? '' : 'on'}">Outdoor</button>
      <button data-action="cal-indoor" data-v="1" class="${s.indoor ? 'on' : ''}">Indoor</button>
    </div>
    <div class="fchips">
      ${['Tous', ...cats].map((c) => `<button class="fchip ${s.cat === c ? 'on' : ''}" data-action="cal-cat" data-v="${esc(c)}">${esc(c)}</button>`).join('')}
    </div>
    <div class="cal-list">${rows || '<div class="empty" style="padding:30px 0">Aucun match dans les 7 prochains jours</div>'}</div>
    <div class="hint" style="text-align:center">Calendrier hockey.be, 7 prochains jours${updated ? ` · mis à jour ${esc(updated)}` : ''}</div>`;
}

// MARK: - Écran Compte

function accountView() {
  const s = Sync.state;
  const pending = Sync.pendingCount();
  let body;
  if (!s.available) {
    body = `<div class="panel"><b>Synchronisation indisponible</b><span class="hint">La bibliothèque Supabase ne s'est pas chargée. L'appli fonctionne quand même sur ce téléphone.</span></div>`;
  } else if (s.user) {
    let status = 'Tout est synchronisé.';
    if (!s.online) status = `Hors ligne. ${pending} modification(s) en attente d'envoi.`;
    else if (s.syncing) status = 'Synchronisation en cours…';
    else if (pending) status = `${pending} modification(s) en attente d'envoi.`;
    body = `
      <div class="panel">
        <span class="hint">Connecté en tant que</span>
        <b>${esc(s.user.email)}</b>
        <span class="hint">${esc(status)}</span>
        ${s.lastError ? `<span class="hint" style="color:var(--red-text)">${esc(s.lastError)}</span>` : ''}
      </div>
      <button class="btn primary block" data-action="sync-now">Synchroniser maintenant</button>
      <button class="btn block" data-action="logout">Se déconnecter</button>
      <div class="hint" style="padding:0 4px">Tes matchs sont sauvegardés en ligne et retrouvés sur un autre téléphone en te connectant avec le même compte.</div>`;
  } else {
    body = `
      <div class="panel">
        <label class="hint" for="acc-email">E-mail</label>
        <input class="input" id="acc-email" type="email" autocomplete="username" inputmode="email" autocapitalize="off" value="${esc(ui.accEmail || '')}">
        <label class="hint" for="acc-pass">Mot de passe (6 caractères minimum)</label>
        <input class="input" id="acc-pass" type="password" autocomplete="current-password">
        <span class="hint" id="acc-msg" style="color:var(--red-text)"></span>
      </div>
      <button class="btn primary block" data-action="login">Se connecter</button>
      <button class="btn block" data-action="signup">Créer un compte</button>
      <div class="hint" style="padding:0 4px">Le compte sert à sauvegarder tes matchs en ligne et à les partager avec les parents. Les parents n'ont pas besoin de compte.</div>`;
  }
  return `
    <div class="topbar">
      <div class="side"><a class="linkbtn" href="#/">${ICON.back} Matchs</a></div>
      <h1>Compte</h1>
      <div class="side right"></div>
    </div>
    ${body}`;
}

async function accountSubmit(mode) {
  const email = document.getElementById('acc-email')?.value || '';
  const pass = document.getElementById('acc-pass')?.value || '';
  const msg = document.getElementById('acc-msg');
  ui.accEmail = email;
  if (!email.includes('@') || pass.length < 6) {
    msg.textContent = 'Indique un e-mail valide et un mot de passe de 6 caractères minimum.';
    return;
  }
  msg.textContent = mode === 'in' ? 'Connexion…' : 'Création du compte…';
  try {
    if (mode === 'in') {
      await Sync.signIn(email, pass);
      toast('Connecté');
      const back = ui.afterLogin;
      ui.afterLogin = null;
      go(back || '#/compte');
    } else {
      const needsConfirm = await Sync.signUp(email, pass);
      msg.style.color = 'var(--green-dark)';
      msg.textContent = needsConfirm
        ? "Compte créé. Ouvre l'e-mail de confirmation, clique sur le lien, puis reviens ici et connecte-toi."
        : 'Compte créé et connecté.';
      if (!needsConfirm) render();
    }
  } catch (err) {
    msg.style.color = 'var(--red-text)';
    msg.textContent = err.message;
  }
}

// MARK: - Écran Match en direct

function syncPill(m) {
  const s = Sync.state;
  if (!s.available || !s.user) return '<span class="pill local">Sur cet appareil</span>';
  if (!s.online) return '<span class="pill warn">Hors ligne</span>';
  if (m.share?.enabled) {
    const n = s.viewers;
    const who = n === 0 ? '' : ` · ${n} ${n > 1 ? 'suivent' : 'suit'}`;
    return `<span class="pill live"><span class="dot"></span>En direct${who}</span>`;
  }
  if (Sync.pendingCount() || s.syncing) return '<span class="pill local">Synchro…</span>';
  return '<span class="pill ok">Synchronisé</span>';
}

function refreshSyncUi() {
  if (ui.route.view === 'live') {
    const m = currentMatch();
    const el = document.getElementById('sync-pill');
    if (m && el) el.innerHTML = syncPill(m);
    if (ui.sheet?.kind === 'share') {
      const v = document.getElementById('share-viewers');
      if (v) v.textContent = viewersLabel();
    }
  } else if (ui.route.view === 'account') {
    // Ne pas effacer un champ en cours de saisie
    const typing = document.activeElement && document.activeElement.tagName === 'INPUT';
    if (!typing) app.innerHTML = accountView();
  }
}

function viewersLabel() {
  const n = Sync.state.viewers;
  if (!Sync.state.liveJoined) return 'Connexion au direct…';
  return n === 0 ? 'Personne ne suit encore ce match' : `${n} personne${n > 1 ? 's suivent' : ' suit'} ce match`;
}

function qrSvg(text) {
  if (typeof window.qrcode !== 'function') return '';
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
}

function liveView(m) {
  const finished = M.isMatchFinished(m);
  const last = M.isLastPeriod(m);
  const fmt = M.formatOf(m);
  const sub = [`${fmt.indoor ? 'Indoor' : 'Outdoor'} ${fmt.label}`, m.info?.pool ? m.info.pool.replace(/^(.*?) (Indoor|Outdoor) - /, '$1 ').replace(/ - /g, ' ') : ''].filter(Boolean).join(' · ');
  return `
    <div class="topbar">
      <div class="side"><a class="iconbtn" href="#/" aria-label="Retour aux matchs">${ICON.back}</a></div>
      <span id="sync-pill" class="lv-status">${syncPill(m)}</span>
      <div class="side right"><button class="iconbtn" data-action="share-match" aria-label="Partager le match">${ICON.share}</button></div>
    </div>

    <div class="lv-clock">
      <div class="lv-clock-top"><span class="lv-period">${M.periodLabel(m)}</span><span class="lv-sub">${esc(sub)}</span></div>
      <span class="lv-time num" id="clock">${M.formatMMSS(M.displayedSeconds(m))}</span>
      <div class="lv-controls">
        <button class="lv-c-small" data-action="sec" data-d="-10" aria-label="Retirer 10 secondes">-10</button>
        <button class="lv-c-main" data-action="toggle-clock" ${finished ? 'disabled' : ''}>${m.clockIsRunning ? 'Pause' : 'Start'}</button>
        <button class="lv-c-next" data-action="next-period" ${last ? 'disabled' : ''}>${last ? 'Fin' : 'Période +'}</button>
        <button class="lv-c-small" data-action="sec" data-d="10" aria-label="Ajouter 10 secondes">+10</button>
      </div>
    </div>

    ${finished ? '<div class="banner-finished">Match terminé</div>' : ''}

    <div class="lv-pc" id="pc-banner" hidden>
      <span class="lv-pc-label">PC</span>
      <span class="lv-pc-team" id="pc-team"></span>
      <span class="lv-pc-sec num" id="pc-text"></span>
      <button data-action="pc-close" aria-label="Fermer le chrono PC">✕</button>
    </div>

    <div class="lv-teams">
      ${teamColumn(m, 'A')}
      ${teamColumn(m, 'B')}
    </div>

    <div class="lv-links">
      <button data-action="timeline">Timeline</button>
      <button data-action="report">Rapport</button>
      <button class="danger" data-action="undo-ask">Annuler le dernier</button>
    </div>
  `;
}

function teamColumn(m, key) {
  const c = Colors.teamColor(m, key);
  const team = key === 'A' ? m.teamA : m.teamB;
  const short = Colors.clubOf(team.name) || team.name;
  return `
    <div class="lv-col" style="--team:${c};--team-tint:${Colors.tint(c, 0.9)}">
      <div id="team-info-${key}"></div>
      <div class="lv-spacer"></div>
      <button class="lv-goal" data-action="goal" data-team="${key}" aria-label="But ${esc(short)}">BUT</button>
      <div class="lv-pair">
        <button class="lv-act" data-action="team-direct" data-type="penaltyCorner" data-team="${key}" aria-label="Penalty corner ${esc(short)}">PC</button>
        <button class="lv-act" data-action="team-direct" data-type="stroke" data-team="${key}" aria-label="Stroke ${esc(short)}">Stroke</button>
      </div>
      <button class="lv-act" data-action="card" data-team="${key}" aria-label="Carton ${esc(short)}">Carton</button>
    </div>`;
}

function teamInfoHtml(m, key, now) {
  const team = key === 'A' ? m.teamA : m.teamB;
  const score = M.currentScore(m)[key.toLowerCase()];
  const pcs = M.currentPCs(m)[key.toLowerCase()];
  const str = M.currentStrokes(m)[key.toLowerCase()];
  const goals = M.goalHistory(m, team.id);
  const visible = goals.slice(-3);
  const hidden = goals.length - visible.length;
  const logo = key === 'A' ? m.info?.logoA : m.info?.logoB;
  const susp = M.activeSuspensions(m, now).filter((x) => x.teamId === team.id).map((x) => {
    const cls = x.type === 'cardGreen' ? 'cb-green' : x.type === 'cardYellow' ? 'cb-yellow' : 'cb-red';
    const rem = x.remainingSeconds == null ? '∞' : M.formatMMSS(x.remainingSeconds);
    return `<div class="cardbadge ${cls}"><span class="chip"></span><b>${esc(M.playerNumberLabel(m, x.teamId, x.playerId))}</b><span class="rem num">${rem}</span></div>`;
  }).join('');
  return `
    <div class="lv-card">
      <span class="lv-name">${logoImg(logo, 'logo md')}${esc(team.name)}</span>
      <span class="lv-score num">${score}</span>
      ${hidden > 0 ? `<span class="lv-more">+${hidden} but${hidden > 1 ? 's' : ''} (Timeline)</span>` : ''}
      ${visible.map((g) => `<div class="lv-goalrow"><span class="num">${esc(g.timeLabel)}</span><b>${esc(g.scorerLabel)}</b></div>`).join('')}
      <div class="lv-stats"><span>PC <b class="num">${pcs}</b></span><span>Stroke <b class="num">${str}</b></span></div>
    </div>
    ${susp ? `<div class="lv-susp">${susp}</div>` : ''}`;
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
      document.getElementById('pc-text').textContent = `${remaining} s`;
      document.getElementById('pc-team').textContent = ui.pcTeam || '';
    } else {
      ui.pcEnd = null;
      banner.hidden = true;
    }
  }

  for (const key of ['A', 'B']) {
    const el = document.getElementById('team-info-' + key);
    if (!el) continue;
    const html = teamInfoHtml(m, key, now);
    if (html !== ui['lastInfo' + key]) {
      el.innerHTML = html;
      ui['lastInfo' + key] = html;
    }
  }
}

function tick() {
  const m = currentMatch();
  if (!m) return;
  const now = Date.now();

  if (M.clampPeriodEnd(m, now)) {
    commit(m);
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
  if (m.share?.enabled) Sync.openLive(m.share.token);
  tick();
}

function leaveLive() {
  clearInterval(ui.tickTimer);
  ui.tickTimer = null;
  releaseScreen();
  if (ui.pcEnd) {
    // Le chrono PC s'arrête en quittant l'écran : on prévient les parents
    ui.pcEnd = null;
    const m = currentMatch();
    if (m?.share?.enabled) Sync.matchChanged(m, { dataChanged: false });
  }
  Sync.closeLive();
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

    case 'calendar':
      body = calendarSheetBody(s);
      break;

    case 'share': {
      const sh = m.share;
      const url = Sync.shareUrl(sh.token);
      const check = (k, label) => `
        <button class="toggle-row" data-action="share-toggle" data-k="${k}" role="switch" aria-checked="${sh[k] !== false}">
          <span>${label}</span><span class="switch ${sh[k] !== false ? 'on' : ''}"></span>
        </button>`;
      body = `
        <div class="topbar">
          <div class="side"></div>
          <h1>Partager</h1>
          <div class="side right"><button class="linkbtn bold" data-action="close-sheet">OK</button></div>
        </div>
        ${sh.enabled ? `
          <div class="panel" style="align-items:center;text-align:center">
            <span class="hint">Les parents scannent le code ou ouvrent le lien. Pas d'appli ni de compte à installer.</span>
            <div class="qr" role="img" aria-label="QR code du lien de suivi">${qrSvg(url)}</div>
            <div class="share-url">${esc(url)}</div>
            <div class="row2" style="width:100%">
              <button class="btn primary" data-action="share-copy">Copier le lien</button>
              <button class="btn outline" data-action="share-send">Envoyer…</button>
            </div>
          </div>
          <div class="section-title">Ce que voient les spectateurs</div>
          <div class="panel" style="padding:0;gap:0">
            ${check('showCards', 'Cartons et suspensions')}
            ${check('showPC', 'Penalty corners et strokes')}
          </div>
          <div class="hint" style="padding:0 4px">Les joueurs apparaissent uniquement par leur numéro. Le lien expire 24 h après la dernière action sur le match.</div>
          <div class="pill live" style="justify-content:center;padding:10px"><span class="dot"></span><span id="share-viewers">${viewersLabel()}</span></div>
          <button class="btn danger block" data-action="share-stop">Arrêter le partage</button>
        ` : `
          <div class="panel"><b>Partage arrêté</b><span class="hint">Les parents ne voient plus ce match.</span></div>
          <button class="btn primary block" data-action="share-restart">Relancer le partage (même lien)</button>
        `}`;
      break;
    }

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
    Sync.matchDeleted(d.id);
    ui.sheet = null;
    render();
  },

  // Nouveau match
  'cancel-new': () => { ui.draft = null; go('#/'); },
  'set-format': (d) => {
    ui.draft.format = d.v;
    ui.draft.yellowDefaultSeconds = M.FORMATS[d.v].yellow;
    render();
  },
  'draft-clear-info': () => { ui.draft.info = null; render(); },
  'set-color': (d) => {
    const dr = ui.draft;
    dr.colors = { ...(dr.colors || {}) };
    if (d.v) dr.colors[d.team] = d.v; else delete dr.colors[d.team];
    for (const k of ['A', 'B']) {
      const el = document.getElementById('swatches-' + k);
      if (el) el.innerHTML = swatches(k);
    }
  },

  // Calendrier hockey.be
  'cal-open': () => {
    const saved = (() => { try { return JSON.parse(localStorage.getItem('hmm.calfilter')) || {}; } catch { return {}; } })();
    ui.sheet = { kind: 'calendar', loading: true, error: null, items: [], indoor: saved.indoor ?? null, cat: saved.cat ?? 'Tous' };
    renderSheet();
    loadCalendarSheet(false);
  },
  'cal-retry': () => { ui.sheet.loading = true; ui.sheet.error = null; renderSheet(); loadCalendarSheet(true); },
  'cal-indoor': (d) => { ui.sheet.indoor = d.v === '1'; ui.sheet.cat = 'Tous'; saveCalFilter(); renderSheet(); },
  'cal-cat': (d) => { ui.sheet.cat = d.v; saveCalFilter(); renderSheet(); },
  'cal-pick': (d) => {
    const it = ui.sheet.visible[Number(d.i)];
    if (!it) return;
    const dr = ui.draft;
    dr.teamAName = it.a;
    dr.teamBName = it.b;
    dr.format = it.format;
    dr.yellowDefaultSeconds = M.FORMATS[it.format].yellow;
    dr.info = { date: it.date, time: it.time, pool: it.pool, venue: it.venue, logoA: it.logoA, logoB: it.logoB, source: 'hockey.be' };
    dr.colors = null; // couleurs automatiques d'après les logos des clubs
    ui.sheet = null;
    render();
    toast(`Format proposé : ${M.FORMATS[it.format].label}. Vérifie-le.`);
  },
  'draft-yellow': (d) => {
    ui.draft.yellowDefaultSeconds = Math.min(900, Math.max(60, ui.draft.yellowDefaultSeconds + Number(d.d)));
    document.getElementById('yellow-val').textContent = M.formatMMSS(ui.draft.yellowDefaultSeconds);
  },
  'create': () => {
    if (!M.draftIsValid(ui.draft)) return;
    ui.draft.colors = draftColors();
    const m = M.createMatchFromDraft(ui.draft);
    matches.push(m);
    commit(m);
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
    commit(m);
    render();
  },
  'sec': (d) => { const m = currentMatch(); M.addManualSeconds(m, Number(d.d)); commit(m); tick(); },
  'next-period': () => {
    const m = currentMatch();
    if (M.nextPeriod(m)) {
      ui.periodAlerted = false;
      ui.alertedCards = new Set(M.finishedTimedCardIds(m));
    }
    commit(m);
    render();
  },

  // Événements
  'goal': (d) => {
    const m = currentMatch();
    const team = d.team === 'A' ? m.teamA : m.teamB;
    ui.sheet = { kind: 'picker', team: d.team, title: `But ${Colors.clubOf(team.name) || team.name}`, purpose: 'goal' };
    renderSheet();
  },
  'pick': (d) => {
    const m = currentMatch();
    const s = ui.sheet;
    const team = s.team === 'A' ? m.teamA : m.teamB;
    if (s.purpose === 'goal') {
      M.addEvent(m, 'goal', { teamId: team.id, playerId: d.id || null });
      commit(m);
      const num = M.playerNumberLabel(m, team.id, d.id || null);
      toast(`But ${team.name}${num ? ' · ' + num : ''}`);
    }
    ui.sheet = null;
    renderSheet();
    tick();
  },
  // PC / stroke : bouton dans la colonne de l'équipe, pas d'écran de choix d'équipe
  'team-direct': (d) => {
    const m = currentMatch();
    const team = d.team === 'A' ? m.teamA : m.teamB;
    M.addEvent(m, d.type, { teamId: team.id });
    if (d.type === 'penaltyCorner') {
      ui.pcEnd = Date.now() + M.pcSeconds(m) * 1000;
      ui.pcTeam = team.name;
    }
    commit(m);
    navigator.vibrate?.(20);
    toast(`${d.type === 'penaltyCorner' ? 'PC' : 'Stroke'} · ${team.name}`);
    tick();
  },
  'pc-close': () => {
    ui.pcEnd = null;
    const m = currentMatch();
    if (m) Sync.matchChanged(m, { dataChanged: false });
    tick();
  },
  'card': (d) => {
    const m = currentMatch();
    ui.sheet = { kind: 'card', team: d.team || null, type: 'cardYellow', duration: m.yellowDefaultSeconds, playerId: null };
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
    commit(m);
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
    commit(m);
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

  // Partage spectateurs
  'share-match': () => {
    const m = currentMatch();
    if (!Sync.state.available) { toast('Synchronisation indisponible'); return; }
    if (!Sync.state.user) {
      toast('Connecte-toi pour partager le match');
      ui.afterLogin = location.hash;
      go('#/compte');
      return;
    }
    if (!m.share) {
      m.share = { token: M.randomToken(), enabled: true, showCards: true, showPC: true };
      commit(m);
      Sync.openLive(m.share.token);
    }
    ui.sheet = { kind: 'share' };
    renderSheet();
  },
  'share-toggle': (d) => {
    const m = currentMatch();
    m.share[d.k] = !(m.share[d.k] !== false);
    commit(m);
    renderSheet();
  },
  'share-copy': async () => {
    try {
      await navigator.clipboard.writeText(Sync.shareUrl(currentMatch().share.token));
      toast('Lien copié');
    } catch {
      toast('Copie impossible sur ce navigateur');
    }
  },
  'share-send': async () => {
    const m = currentMatch();
    const url = Sync.shareUrl(m.share.token);
    if (navigator.share) {
      try { await navigator.share({ title: `${m.teamA.name} vs ${m.teamB.name} en direct`, url }); } catch { /* annulé */ }
    } else {
      actions['share-copy']();
    }
  },
  'share-stop': () => {
    const m = currentMatch();
    m.share.enabled = false;
    commit(m);
    renderSheet();
    render();
    toast('Partage arrêté');
  },
  'share-restart': () => {
    const m = currentMatch();
    m.share.enabled = true;
    commit(m);
    Sync.openLive(m.share.token);
    renderSheet();
    render();
  },

  // Compte
  'account': () => go('#/compte'),
  'login': () => accountSubmit('in'),
  'signup': () => accountSubmit('up'),
  'logout': async () => {
    await Sync.signOut();
    toast('Déconnecté. Les matchs restent sur ce téléphone.');
    render();
  },
  'sync-now': async () => {
    await Sync.fullSync();
    toast(Sync.state.lastError ? Sync.state.lastError : 'Synchronisé');
  },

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

Colors.loadClubColors().then(() => { if (ui.route.view === 'new') render(); });

Sync.onChange(refreshSyncUi);
Sync.init({
  getMatches: () => matches,
  setMatches: (list) => { matches = list; },
  persist: save,
  getPcEnd: (id) => (currentMatch()?.id === id && ui.pcEnd && ui.pcEnd > Date.now() ? ui.pcEnd : null),
  onRemoteChange: () => {
    // Matchs reçus d'un autre appareil : on rafraîchit sans fermer une feuille ouverte
    if (ui.route.view === 'home') render();
    else if (ui.route.view === 'live' && !currentMatch()) go('#/');
  },
});

onRoute();
