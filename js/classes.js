// The classes this iPad can send work to. Shared iPads move between classes,
// so a device keeps a list, and the student picks one when sending.
//
// Shared with Word Helper and the Classroom Inbox join page (same website,
// same storage), in localStorage['pagepal.settings']:
//   classes: [{ name, url, secret }, …]  every class on this device
//   teacher: { name, url, secret }        the class used last (older versions
//                                         of the tools read only this)
// A class is known by its inbox address plus its name, because one teacher's
// inbox can serve several classes.

/** A string that identifies a class. */
export const classKey = c => (c ? `${c.url}\n${c.name}` : '');

const isClass = c => !!(c && typeof c.name === 'string' && c.name && typeof c.url === 'string' && c.url && typeof c.secret === 'string' && c.secret);
const tidy = c => ({ name: c.name, url: c.url, secret: c.secret });

/** The device's classes, oldest first (a lone `teacher` from older versions is included). */
export function classesIn(settings) {
  const list = Array.isArray(settings && settings.classes) ? settings.classes.filter(isClass).map(tidy) : [];
  const last = settings && settings.teacher;
  if (isClass(last) && !list.some(c => classKey(c) === classKey(last))) list.unshift(tidy(last));
  return list;
}

/** Settings changes that add a class (or refresh its key if it's already there) and make it the last used. */
export function addingClass(settings, cls) {
  if (!isClass(cls)) throw new Error('Not a class');
  const c = tidy(cls);
  const list = classesIn(settings);
  const i = list.findIndex(x => classKey(x) === classKey(c));
  if (i >= 0) list[i] = c; else list.push(c);
  return { classes: list, teacher: c };
}

/** Settings changes that remove a class. If it was the last used, another (or none) takes its place. */
export function removingClass(settings, key) {
  const list = classesIn(settings).filter(c => classKey(c) !== key);
  const last = settings && settings.teacher;
  const teacher = last && classKey(last) !== key && isClass(last) ? tidy(last) : (list[list.length - 1] || null);
  return { classes: list, teacher };
}

/** Find a class by its key. */
export function findClass(settings, key) {
  return classesIn(settings).find(c => classKey(c) === key) || null;
}

// ── This device's random ID ────────────────────────────
// The inbox counts sends per iPad per day with it (a fair-use limit). It's a
// random string, made once per browser and shared by the tools on this site;
// it says nothing about the student, and the inbox keeps it only as today's
// count. Clearing website data makes a new one.
const SETTINGS_KEY = 'pagepal.settings';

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
