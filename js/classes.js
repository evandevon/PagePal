// The classes this iPad can send work to. Shared iPads move between classes,
// so a device keeps a list, and the student picks a class when sending.
//
// Shared by PagePal, Word Helper and the Classroom Inbox join page (same
// website, same storage), in localStorage['pagepal.settings']:
//   memberships: [{ url, secret, scope, label, classes: [{id, name}], checked, stale? }, …]
//     One per class code the iPad joined with. scope says what the code
//     covers ('all', 'group:<name>' or 'class:<id>'); classes is the list the
//     inbox gave last time (checked = when, in ms). The tools ask the inbox
//     for it again before sending, so new classes appear and removed ones go.
//     stale = the inbox no longer knows this iPad (Disconnect every iPad).
//   lastClass: '<url>\n<class id>'   the class picked last time
//   deviceId: a random ID for the per-iPad daily limit (see deviceId below)
// Older versions kept `classes` and `teacher` here; version 8 inboxes don't
// accept those keys, so they're dropped when a membership is saved.
//
// Keep this file the same in PagePal (js/classes.js) and Classroom Inbox
// (js/classes.js); Word Helper has a copy of the same logic in wh.js.

export const SETTINGS_KEY = 'pagepal.settings';
/** How long a class list is trusted before asking the inbox again (ms). */
export const FRESH_FOR = 60 * 1000;

const isUrl = u => /^https:\/\/script\.google(usercontent)?\.com\/.+/.test(String(u || ''));
const isScope = s => /^(all|group:.{0,60}|class:c[0-9a-f]{8})$/.test(String(s || ''));
const isClassItem = c => !!(c && /^c[0-9a-f]{8}$/.test(String(c.id)) && typeof c.name === 'string' && c.name);

/** A string that identifies a membership (one inbox, one class code's reach). */
export const membershipKey = m => (m ? `${m.url}\n${m.scope}` : '');
/** A string that identifies a class (one inbox, one class). */
export const classKey = c => (c ? `${c.url}\n${c.id}` : '');

function tidyMembership(m) {
  if (!m || !isUrl(m.url) || typeof m.secret !== 'string' || !m.secret || !isScope(m.scope)) return null;
  return {
    url: m.url,
    secret: m.secret,
    scope: m.scope,
    label: String(m.label || 'My class').slice(0, 90),
    classes: (Array.isArray(m.classes) ? m.classes : []).filter(isClassItem).slice(0, 200)
      .map(c => ({ id: String(c.id), name: String(c.name).slice(0, 100) })),
    checked: Number(m.checked) || 0,
    ...(m.stale ? { stale: true } : {}),
  };
}

/** The device's memberships, in the order they were added. */
export function membershipsIn(settings) {
  const list = Array.isArray(settings && settings.memberships) ? settings.memberships : [];
  const out = [];
  list.forEach(m => {
    const t = tidyMembership(m);
    if (t && !out.some(x => membershipKey(x) === membershipKey(t))) out.push(t);
  });
  return out;
}

/** Every class the device can send to: [{url, secret, id, name, from}], each once. */
export function classesIn(settings) {
  const out = [];
  membershipsIn(settings).forEach(m => {
    if (m.stale) return;
    m.classes.forEach(c => {
      const cls = { url: m.url, secret: m.secret, id: c.id, name: c.name, from: membershipKey(m) };
      if (!out.some(x => classKey(x) === classKey(cls))) out.push(cls);
    });
  });
  return out;
}

/** Find a class by its key. */
export function findClass(settings, key) {
  return classesIn(settings).find(c => classKey(c) === key) || null;
}

/**
 * Settings changes that add a membership (from joining with a class code),
 * or replace the one with the same reach. The inbox's sending key is the same
 * for all its codes, so other memberships of that inbox get it too.
 */
export function addingMembership(settings, m, now = Date.now()) {
  const t = tidyMembership({ ...m, checked: now, stale: false });
  if (!t) throw new Error('Not a class code');
  const list = membershipsIn(settings).map(x => (x.url === t.url ? { ...x, secret: t.secret, stale: undefined } : x))
    .map(x => tidyMembership(x));
  const i = list.findIndex(x => membershipKey(x) === membershipKey(t));
  if (i >= 0) list[i] = t; else list.push(t);
  const only = t.classes.length === 1 ? classKey({ url: t.url, id: t.classes[0].id }) : settings && settings.lastClass;
  return { memberships: list, lastClass: only || '', classes: [], teacher: null };
}

/** Settings changes that remove a membership. */
export function removingMembership(settings, key) {
  return { memberships: membershipsIn(settings).filter(m => membershipKey(m) !== key) };
}

/** Memberships whose class list is older than FRESH_FOR (or all, with force). */
export function needingCheck(settings, now = Date.now(), force = false) {
  return membershipsIn(settings).filter(m => !m.stale && (force || now - m.checked > FRESH_FOR));
}

/**
 * Ask each inbox for its classes again. post(url, body) → Promise of the
 * inbox's reply. Returns settings changes, or null if nothing changed.
 * A network problem keeps the list it had; 'wrong-code' marks the
 * membership stale (the teacher disconnected every iPad).
 */
export async function refreshMemberships(settings, post, { now = Date.now(), force = false } = {}) {
  const due = needingCheck(settings, now, force);
  if (!due.length) return null;
  const replies = await Promise.all(due.map(m => post(m.url, { action: 'classes', secret: m.secret, scope: m.scope }).catch(() => null)));
  let changed = false;
  const list = membershipsIn(settings).map(m => {
    const i = due.findIndex(d => membershipKey(d) === membershipKey(m));
    if (i < 0) return m;
    const r = replies[i];
    if (r && r.ok && Array.isArray(r.classes)) {
      changed = true;
      return tidyMembership({ ...m, classes: r.classes, label: r.label || m.label, checked: now, stale: false });
    }
    if (r && r.error === 'wrong-code') { changed = true; return { ...m, stale: true }; }
    return m;
  });
  return changed ? { memberships: list } : null;
}

/** "All classes · 3 classes", "Group: 2027 · 2 classes", or the class's name. */
export function describeMembership(m) {
  if (m.stale) return `${m.label} · disconnected: scan a new class code`;
  if (m.scope.startsWith('class:')) return m.classes[0] ? m.classes[0].name : `${m.label} · removed by your teacher`;
  const n = m.classes.length;
  return `${m.label} · ${n === 0 ? 'no classes yet' : n === 1 ? '1 class' : n + ' classes'}`;
}

// ── This device's random ID ────────────────────────────
// The inbox counts sends per iPad per day with it (a fair-use limit). It's a
// random string, made once per browser and shared by the tools on this site;
// it says nothing about the student, and the inbox keeps it only as today's
// count. Clearing website data makes a new one.

/** This browser's random ID, made on first use. */
export function deviceId(storage = globalThis.localStorage) {
  let s = {};
  try { s = JSON.parse(storage.getItem(SETTINGS_KEY)) || {}; } catch { s = {}; }
  if (typeof s.deviceId === 'string' && /^[\w-]{8,64}$/.test(s.deviceId)) return s.deviceId;
  const id = 'ipad-' + (globalThis.crypto && crypto.randomUUID ? crypto.randomUUID()
    : Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 10)).join('-'));
  s.deviceId = id;
  try { storage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* storage blocked: a new ID each time */ }
  return id;
}
