// sync.js
// Synchronisation avec Supabase : compte arbitre, envoi/réception des matchs,
// partage public (version sans noms) et diffusion en direct vers les parents.
//
// Principe "hors ligne d'abord" : tout est enregistré sur le téléphone d'abord.
// Les matchs modifiés sont marqués "à envoyer" et partent dès que le réseau est là.

import * as M from './model.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const DIRTY_KEY = 'hmm.dirty.v1';
const DELETED_KEY = 'hmm.deleted.v1';
const SHARE_TTL_MS = 24 * 3600 * 1000; // le lien expire 24 h après la dernière activité

const sb = window.supabase?.createClient
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    })
  : null;

export const state = {
  available: !!sb,
  user: null,
  online: navigator.onLine,
  syncing: false,
  lastError: null,
  viewers: 0,
  liveToken: null,
  liveJoined: false,
};

let hooks = { getMatches: () => [], setMatches: () => {}, persist: () => {}, getPcEnd: () => null, onRemoteChange: () => {} };
const listeners = new Set();
const dirty = new Set(loadIds(DIRTY_KEY));
const deleted = new Set(loadIds(DELETED_KEY));
let pushTimer = null;
let pushing = false;
let live = null;

// MARK: - Utilitaires

function loadIds(key) {
  try { return JSON.parse(localStorage.getItem(key)) || []; } catch { return []; }
}
function saveIds() {
  try {
    localStorage.setItem(DIRTY_KEY, JSON.stringify([...dirty]));
    localStorage.setItem(DELETED_KEY, JSON.stringify([...deleted]));
  } catch { /* stockage plein : pas bloquant */ }
}
function emit() { listeners.forEach((fn) => { try { fn(state); } catch (e) { console.error(e); } }); }
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function pendingCount() { return dirty.size + deleted.size; }

export function appBaseUrl() {
  return location.origin + location.pathname.replace(/[^/]*$/, '');
}
export function shareUrl(token) {
  return `${appBaseUrl()}suivi.html?t=${encodeURIComponent(token)}`;
}

function frenchError(err) {
  const msg = (err && (err.message || err.error_description)) || String(err);
  if (/Invalid login credentials/i.test(msg)) return 'E-mail ou mot de passe incorrect.';
  if (/Email not confirmed/i.test(msg)) return "Confirme d'abord ton adresse avec le lien reçu par e-mail.";
  if (/User already registered/i.test(msg)) return 'Un compte existe déjà avec cet e-mail. Connecte-toi.';
  if (/Password should be at least/i.test(msg)) return 'Le mot de passe doit contenir au moins 6 caractères.';
  if (/rate limit/i.test(msg)) return 'Trop de tentatives. Réessaie dans quelques minutes.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return 'Pas de connexion internet.';
  return msg;
}

// MARK: - Initialisation

export async function init(h) {
  hooks = { ...hooks, ...h };
  window.addEventListener('online', () => { state.online = true; emit(); schedulePush(0); reopenLive(); });
  window.addEventListener('offline', () => { state.online = false; emit(); });
  if (!sb) { emit(); return; }

  sb.auth.onAuthStateChange((event, session) => {
    const wasUser = state.user?.id;
    state.user = session?.user ?? null;
    emit();
    // Pas d'appel Supabase directement dans ce callback (recommandation Supabase) : on décale.
    if (state.user && state.user.id !== wasUser) setTimeout(() => fullSync(), 0);
    if (!state.user) closeLive();
  });

  const { data } = await sb.auth.getSession();
  state.user = data.session?.user ?? null;
  emit();
  if (state.user) fullSync();
}

// MARK: - Compte

export async function signIn(email, password) {
  if (!sb) throw new Error('Synchronisation indisponible');
  const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw new Error(frenchError(error));
}

/// Retourne true si un e-mail de confirmation a été envoyé (compte pas encore actif).
export async function signUp(email, password) {
  if (!sb) throw new Error('Synchronisation indisponible');
  const { data, error } = await sb.auth.signUp({
    email: email.trim(),
    password,
    options: { emailRedirectTo: appBaseUrl() },
  });
  if (error) throw new Error(frenchError(error));
  return !data.session;
}

export async function signOut() {
  if (!sb) return;
  closeLive();
  await sb.auth.signOut();
}

// MARK: - Matchs

/// À appeler après chaque modification d'un match (déjà sauvegardé localement).
export function matchChanged(m, { dataChanged = true } = {}) {
  if (dataChanged) {
    dirty.add(m.id);
    saveIds();
  }
  if (m.share && live?.token === m.share.token) broadcast(m);
  schedulePush(dataChanged ? 800 : 300);
  emit();
}

export function matchDeleted(id) {
  dirty.delete(id);
  deleted.add(id);
  saveIds();
  schedulePush(0);
  emit();
}

function schedulePush(delay) {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(push, delay);
}

export async function push() {
  if (!sb || !state.user || !navigator.onLine) return;
  if (pushing) { schedulePush(1000); return; }
  pushing = true;
  state.syncing = true;
  emit();
  try {
    const matches = hooks.getMatches();
    const ids = [...dirty];
    const toSend = ids.map((id) => matches.find((m) => m.id === id)).filter(Boolean);
    const sentVersion = new Map(toSend.map((m) => [m.id, m.updatedAt || 0]));

    if (toSend.length) {
      const rows = toSend.map((m) => ({ id: m.id, data: m, deleted: false, updated_at: new Date().toISOString() }));
      const { error } = await sb.from('matches').upsert(rows);
      if (error) throw error;
    }

    for (const m of toSend) {
      if (m.share?.token) await pushShare(m);
    }

    const delIds = [...deleted];
    if (delIds.length) {
      const rows = delIds.map((id) => ({ id, data: {}, deleted: true, updated_at: new Date().toISOString() }));
      const { error } = await sb.from('matches').upsert(rows);
      if (error) throw error;
      const { error: e2 } = await sb.from('shares').update({ enabled: false }).in('match_id', delIds);
      if (e2) throw e2;
    }

    // On ne retire que ce qui a été envoyé (une modification arrivée pendant l'envoi reste en file)
    ids.forEach((id) => {
      const m = hooks.getMatches().find((x) => x.id === id);
      if (!m || (m.updatedAt || 0) === sentVersion.get(id)) dirty.delete(id);
    });
    delIds.forEach((id) => deleted.delete(id));
    saveIds();
    state.lastError = null;
  } catch (err) {
    state.lastError = frenchError(err);
    console.warn('Synchro', err);
    schedulePush(15000);
  } finally {
    pushing = false;
    state.syncing = false;
    emit();
  }
}

async function pushShare(m) {
  const snapshot = M.publicSnapshot(m, { pcEnd: hooks.getPcEnd(m.id) });
  const { error } = await sb.from('shares').upsert({
    token: m.share.token,
    match_id: m.id,
    enabled: !!m.share.enabled,
    snapshot,
    expires_at: new Date(Date.now() + SHARE_TTL_MS).toISOString(),
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
}

/// Récupère les matchs du compte et les fusionne avec ceux du téléphone.
export async function pull() {
  if (!sb || !state.user || !navigator.onLine) return;
  const { data, error } = await sb.from('matches').select('id, data, deleted');
  if (error) throw error;

  const list = [...hooks.getMatches()];
  const remoteIds = new Set();
  let changed = false;

  for (const row of data) {
    remoteIds.add(row.id);
    if (deleted.has(row.id)) continue;
    const i = list.findIndex((m) => m.id === row.id);
    if (row.deleted) {
      if (i >= 0 && !dirty.has(row.id)) { list.splice(i, 1); changed = true; }
      continue;
    }
    if (i < 0) { list.push(row.data); changed = true; }
    else if (!dirty.has(row.id) && (row.data.updatedAt || 0) > (list[i].updatedAt || 0)) {
      list[i] = row.data;
      changed = true;
    }
  }

  // Matchs créés sur ce téléphone et jamais envoyés
  for (const m of list) if (!remoteIds.has(m.id)) dirty.add(m.id);
  saveIds();

  if (changed) {
    hooks.setMatches(list);
    hooks.persist();
    hooks.onRemoteChange();
  }
}

export async function fullSync() {
  try {
    state.syncing = true;
    emit();
    await pull();
    await push();
    state.lastError = null;
  } catch (err) {
    state.lastError = frenchError(err);
  } finally {
    state.syncing = false;
    emit();
  }
}

// MARK: - Direct (Realtime) : diffusion vers les parents + nombre de spectateurs

export function openLive(token) {
  if (!sb || !state.user || !token) return;
  if (live?.token === token) return;
  closeLive();
  const channel = sb.channel('share-' + token, { config: { broadcast: { self: false }, presence: { key: 'arbitre' } } });
  live = { token, channel, joined: false };
  state.liveToken = token;

  channel.on('presence', { event: 'sync' }, () => {
    const st = channel.presenceState();
    state.viewers = Object.entries(st)
      .filter(([key]) => key !== 'arbitre')
      .reduce((n, [, metas]) => n + metas.length, 0);
    emit();
  });

  channel.subscribe((status) => {
    if (!live || live.channel !== channel) return;
    live.joined = status === 'SUBSCRIBED';
    state.liveJoined = live.joined;
    emit();
    if (live.joined) {
      const m = hooks.getMatches().find((x) => x.share?.token === token);
      if (m) broadcast(m);
    }
  });
}

export function closeLive() {
  if (live) {
    try { sb.removeChannel(live.channel); } catch { /* déjà fermé */ }
  }
  live = null;
  state.liveToken = null;
  state.liveJoined = false;
  state.viewers = 0;
  emit();
}

function reopenLive() {
  if (live && !live.joined) {
    const token = live.token;
    closeLive();
    openLive(token);
  }
}

function broadcast(m) {
  if (!live || !live.joined) return;
  const snapshot = M.publicSnapshot(m, { pcEnd: hooks.getPcEnd(m.id) });
  Promise.resolve(live.channel.send({ type: 'broadcast', event: m.share.enabled ? 'snap' : 'stop', payload: snapshot }))
    .catch(() => {});
}
