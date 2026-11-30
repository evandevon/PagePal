// The classes an iPad can send to (js/classes.js). The same file is in PagePal.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classKey, membershipKey, membershipsIn, classesIn, findClass, addingMembership, removingMembership,
  needingCheck, refreshMemberships, describeMembership, deviceId, FRESH_FOR,
} from '../js/classes.js';

const A = 'https://script.google.com/macros/s/A/exec';
const B = 'https://script.google.com/macros/s/B/exec';
const K3 = { id: 'c00000001', name: '3/4K' };
const L5 = { id: 'c00000002', name: '5/6L' };
const ART = { id: 'c00000003', name: 'Art' };
const one = { url: A, secret: 'a'.repeat(24), scope: 'class:c00000001', label: '3/4K', classes: [K3] };
const all = { url: A, secret: 'a'.repeat(24), scope: 'all', label: 'All classes', classes: [K3, L5] };
const other = { url: B, secret: 'b'.repeat(24), scope: 'group:2027', label: 'Group: 2027', classes: [ART] };
const apply = (s, changes) => ({ ...s, ...changes });

test('older settings (classes/teacher) give no classes: those keys no longer work', () => {
  const old = { name: '3/4K', url: A, secret: 'a'.repeat(24) };
  assert.deepEqual(classesIn({ teacher: old, classes: [old] }), []);
  assert.deepEqual(classesIn({}), []);
  assert.deepEqual(classesIn({ memberships: 'nope' }), []);
});

test('joining adds a membership; its classes can be sent to; old keys are dropped', () => {
  let s = { studentName: 'Mia S', teacher: { name: 'x' }, classes: [{ name: 'x' }] };
  s = apply(s, addingMembership(s, one, 1000));
  assert.deepEqual(s.memberships, [{ ...one, checked: 1000 }]);
  assert.equal(s.lastClass, A + '\nc00000001', 'a code for one class picks it');
  assert.deepEqual(s.classes, []);
  assert.equal(s.teacher, null);
  assert.equal(s.studentName, 'Mia S');
  assert.deepEqual(classesIn(s), [{ url: A, secret: 'a'.repeat(24), id: 'c00000001', name: '3/4K', from: membershipKey(one) }]);
});

test('several codes: classes are listed once each, in order; the same code again replaces it', () => {
  let s = {};
  s = apply(s, addingMembership(s, one));
  s = apply(s, addingMembership(s, all));
  s = apply(s, addingMembership(s, other));
  assert.deepEqual(classesIn(s).map(c => c.name), ['3/4K', '5/6L', 'Art'], '3/4K once, though two codes cover it');
  s = apply(s, addingMembership(s, { ...all, classes: [L5] }));
  assert.equal(membershipsIn(s).length, 3);
  assert.deepEqual(membershipsIn(s)[1].classes, [L5]);
  assert.equal(findClass(s, classKey({ url: B, id: 'c00000003' })).secret, 'b'.repeat(24));
  assert.equal(findClass(s, 'nope'), null);
});

test('joining again after “Disconnect every iPad” gives every code from that inbox the new key', () => {
  let s = {};
  s = apply(s, addingMembership(s, one));
  s = apply(s, addingMembership(s, other));
  s = { ...s, memberships: s.memberships.map(m => (m.url === A ? { ...m, stale: true } : m)) };
  assert.deepEqual(classesIn(s).map(c => c.name), ['Art'], 'a disconnected code’s classes are hidden');
  s = apply(s, addingMembership(s, { ...all, secret: 'n'.repeat(24) }));
  const byScope = Object.fromEntries(membershipsIn(s).map(m => [m.scope, m]));
  assert.equal(byScope['class:c00000001'].secret, 'n'.repeat(24));
  assert.equal(byScope['class:c00000001'].stale, undefined);
  assert.equal(byScope['group:2027'].secret, 'b'.repeat(24), 'another inbox is untouched');
});

test('removing a membership', () => {
  let s = {};
  s = apply(s, addingMembership(s, one));
  s = apply(s, addingMembership(s, other));
  s = apply(s, removingMembership(s, membershipKey(one)));
  assert.deepEqual(classesIn(s).map(c => c.name), ['Art']);
});

test('nonsense is ignored: bad addresses, scopes or class IDs', () => {
  const s = { memberships: [
    { ...one, url: 'https://evil.example/exec' },
    { ...one, scope: 'everything' },
    { ...all, classes: [K3, { id: 'bad', name: 'x' }, { id: 'c00000009', name: '' }, null] },
    { ...all }, // a duplicate
  ] };
  assert.deepEqual(membershipsIn(s).map(m => m.scope), ['all']);
  assert.deepEqual(classesIn(s).map(c => c.name), ['3/4K']);
  assert.throws(() => addingMembership({}, { ...one, url: 'https://evil.example/' }));
});

test('class lists are asked for again when over a minute old (or when forced)', async () => {
  let s = {};
  s = apply(s, addingMembership(s, all, 1000));
  s = apply(s, addingMembership(s, other, 1000));
  assert.deepEqual(needingCheck(s, 1000 + FRESH_FOR), []);
  assert.equal(needingCheck(s, 1001 + FRESH_FOR).length, 2);
  assert.equal(needingCheck(s, 1000, true).length, 2);

  const asked = [];
  const post = async (url, body) => {
    asked.push([url, body]);
    if (url === A) return { ok: true, label: 'All classes', classes: [K3, L5, { id: 'c00000004', name: '1/2C' }] };
    return { ok: false, error: 'wrong-code' };
  };
  const changes = await refreshMemberships(s, post, { now: 99999, force: true });
  assert.deepEqual(asked, [[A, { action: 'classes', secret: 'a'.repeat(24), scope: 'all' }], [B, { action: 'classes', secret: 'b'.repeat(24), scope: 'group:2027' }]]);
  s = apply(s, changes);
  assert.deepEqual(classesIn(s).map(c => c.name), ['3/4K', '5/6L', '1/2C'], 'a new class appears; the disconnected inbox’s go');
  assert.equal(membershipsIn(s)[0].checked, 99999);
  assert.equal(membershipsIn(s)[1].stale, true);
  assert.match(describeMembership(membershipsIn(s)[1]), /disconnected: scan a new class code/);

  // No wifi: keep what we had; nothing to change.
  const offline = async () => { throw new Error('offline'); };
  assert.equal(await refreshMemberships(s, offline, { force: true }), null);
  assert.equal(await refreshMemberships(s, post, { now: 99999 + 10 }), null, 'fresh enough: nothing asked');
});

test('describing a membership for Settings', () => {
  assert.equal(describeMembership({ ...all, classes: [K3, L5] }), 'All classes · 2 classes');
  assert.equal(describeMembership({ ...other, classes: [] }), 'Group: 2027 · no classes yet');
  assert.equal(describeMembership(one), '3/4K');
  assert.equal(describeMembership({ ...one, classes: [] }), '3/4K · removed by your teacher');
});

test('the iPad ID: random, made once, kept with the other settings', () => {
  const mem = new Map([['pagepal.settings', JSON.stringify({ studentName: 'Mia S' })]]);
  const storage = { getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  const id = deviceId(storage);
  assert.match(id, /^ipad-[\w-]{8,}$/);
  assert.equal(deviceId(storage), id, 'same ID next time');
  const s = JSON.parse(mem.get('pagepal.settings'));
  assert.equal(s.studentName, 'Mia S', 'other settings kept');
  assert.equal(s.deviceId, id);
});
