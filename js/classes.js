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
