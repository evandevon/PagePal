import test from 'node:test';
import assert from 'node:assert/strict';
import { classKey, classesIn, addingClass, removingClass, findClass } from '../js/classes.js';

const A = { name: '3/4K', url: 'https://script.google.com/macros/s/A/exec', secret: 'a'.repeat(24) };
const B = { name: '5/6L', url: 'https://script.google.com/macros/s/B/exec', secret: 'b'.repeat(24) };
const A2 = { ...A, name: '3/4K Maths' }; // same inbox, another class

test('an older device with one teacher has that one class', () => {
  assert.deepEqual(classesIn({ teacher: A }), [A]);
  assert.deepEqual(classesIn({ teacher: null }), []);
  assert.deepEqual(classesIn({}), []);
});

test('adding classes keeps them all and makes the new one the last used', () => {
  let s = { teacher: A };
  s = { ...s, ...addingClass(s, B) };
  s = { ...s, ...addingClass(s, A2) };
  assert.deepEqual(s.classes.map(c => c.name), ['3/4K', '5/6L', '3/4K Maths']);
  assert.equal(s.teacher.name, '3/4K Maths');
  const again = addingClass(s, { ...B, secret: 'c'.repeat(24), extra: 1 }); // rejoining refreshes the key
  assert.equal(again.classes.length, 3);
  assert.deepEqual(findClass(again, classKey(B)), { ...B, secret: 'c'.repeat(24) });
  assert.throws(() => addingClass(s, { name: 'x' }));
});

test('removing a class; the last used moves to another, or none', () => {
  let s = { classes: [A, B], teacher: B };
  s = { ...s, ...removingClass(s, classKey(A)) };
  assert.deepEqual(s.classes, [B]);
  assert.deepEqual(s.teacher, B, 'last used kept');
  s = { classes: [A, B], teacher: B };
  s = { ...s, ...removingClass(s, classKey(B)) };
  assert.deepEqual(s.teacher, A, 'another takes its place');
  s = { ...s, ...removingClass(s, classKey(A)) };
  assert.deepEqual(s, { classes: [], teacher: null });
});

test('broken entries are ignored', () => {
  assert.deepEqual(classesIn({ classes: [A, null, { name: 'x' }, 'junk'], teacher: null }), [A]);
});

import { deviceId } from '../js/classes.js';

test('the iPad ID: random, made once, kept with the other settings', () => {
  const mem = new Map([['pagepal.settings', JSON.stringify({ studentName: 'Mia S' })]]);
  const storage = { getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  const id = deviceId(storage);
  assert.match(id, /^ipad-[\w-]{8,}$/);
  assert.equal(deviceId(storage), id, 'same ID next time');
  const s = JSON.parse(mem.get('pagepal.settings'));
  assert.equal(s.studentName, 'Mia S', 'other settings kept');
  assert.equal(s.deviceId, id);
  const other = new Map();
  assert.notEqual(deviceId({ getItem: k => other.get(k) ?? null, setItem: (k, v) => other.set(k, v) }), id, 'another iPad gets another ID');
});
