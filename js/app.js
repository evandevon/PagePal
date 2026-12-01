// PagePal — connects the modules to the page.

import { APP_VERSION } from './config.js';
import { $, toast, hideToast, escapeHtml, showBusy, setBusyText, pickFile } from './ui.js';
import { getSettings, getSetting, setSetting, setSettings, onSettingChange } from './settings.js';
import { classKey, membershipKey, classesIn, membershipsIn, addingMembership, removingMembership, findClass, refreshMemberships, describeMembership } from './classes.js';
import { DISPLAY_MODES, applyDisplayMode, FONTS, fontKey, applyFont } from './display-modes.js';
import * as tts from './tts.js';
import { Dictation, dictationStatus } from './dictation.js';
import { SessionLog, fmtDuration } from './session-log.js';
import { requestPersistence } from './store.js';
import * as worksheets from './worksheets.js';
import { UnsupportedFileError } from './worksheets.js';
import { blobToCanvas } from './image-tools.js';
import { cropImage } from './crop.js';
import { scanQr } from './qr-scan.js';
import { parseLink, firstLinkIn } from './links.js';
import { fetchDrive, fetchUrl, RemoteError } from './remote.js';
import { initViewer, openWorksheet, closeWorksheet, currentWorksheet, currentAnnotator, currentPageNumber, renameCurrent, pageImages, visibleSpot, goToPage, wordsInSwipe, highlightHeard, clearHeard } from './viewer.js';
import { speakable, warmUpOcr, errorDetail, releaseReader } from './page-text.js';
import { TEMPLATES, renderTemplate } from './templates.js';
import { COLORS, COLOR_NAMES, answerText } from './annotate.js';
import { shareWork, saveWork, emailSummary, sendToTeacher, joinInbox, postJson, INBOX_ERRORS, SEND_HELP } from './send.js';

const settings = getSettings();

// ── Display mode, voice and speed ──────────────────────
applyDisplayMode(settings.displayMode);
applyFont(fontKey(settings.readFont, settings.displayMode));
tts.setVoice(settings.voiceName);
tts.setRate(settings.speechRate);

// ── Student name ───────────────────────────────────────
const nameInput = $('#student-name');
nameInput.value = settings.studentName;
nameInput.addEventListener('input', () => {
  const name = nameInput.value.trim();
  setSetting('studentName', name);
  if (wsSession) wsSession.student = name;
});

/** The name on the open worksheet. Also becomes this iPad's name for next time. */
function setWorkStudent(name) {
  name = String(name || '').trim().slice(0, 60);
  setSetting('studentName', name);
  nameInput.value = name;
  if (wsSession) wsSession.student = name;
  const rec = currentWorksheet();
  if (rec) { rec.student = name; scheduleSave(); }
}

// ── The open worksheet's session (time, words, listening) ─
let wsSession = null;

// ── Errors from any worksheet source ──────────────────
function explain(err) {
  console.warn(err);
  if (err instanceof RemoteError || err instanceof UnsupportedFileError || err instanceof worksheets.PicturesUnreadableError) return err.message;
  if (err && /password/i.test(err.name + err.message)) return 'That PDF is password-protected. Save a copy without a password and try again.';
  if (err && /Invalid PDF|InvalidPDF/i.test(err.name + err.message)) return 'That PDF looks damaged. Try downloading it again.';
  return 'Something went wrong opening that worksheet. Try again, or ask your teacher for a PDF.';
}

// ── Opening worksheets ────────────────────────────────
async function openRecord(record, { push = true } = {}) {
  const hide = showBusy('Opening the worksheet…');
  try {
    // Always open a fresh copy with its pictures in memory (Safari can lose
    // track of saved pictures in a page that's been open a while).
    record = (await worksheets.load(record.id)) || record;
    // Each worksheet keeps the name of the student who started it, so on a
    // shared iPad Mia's sheet still says Mia when Jack has the iPad.
    const student = record.student || getSetting('studentName');
    if (!record.student && student) record.student = student;
    wsSession = SessionLog.fromState(record.session, { student, worksheet: record.title });
    await openWorksheet(record);
    wsSession.logEvent('open');
    resetTools();
    if (record.lastPage > 1) goToPage(record.lastPage, { smooth: false });
    if (!(record.annotations || []).length) toast('Press and hold where your answer goes to type, talk, tick or draw. To hear words, tap Hear and swipe over them.', 7000);
    else if (record.lastPage > 1) toast(`Back on page ${record.lastPage}, where you stopped.`);
    if (push) history.pushState({ ws: record.id }, '', '#ws=' + record.id);
  } catch (err) {
    closeWorksheet();
    toast(explain(err), 6000);
  } finally {
    hide();
  }
}

function backToHome() {
  if (history.state && history.state.ws) history.back();
  else showHome();
}

function showHome() {
  hidePageMenu();
  $('#draw-bar').hidden = true;
  $('#hear-bar').hidden = true;
  flushSave();
  if (viewerDictation) viewerDictation.abort();
  tts.stop();
  closeWorksheet();
  wsSession = null;
  renderRecent();
}

// ── Saving answers and session data with the worksheet ─
let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 600);
}
function flushSave() {
  clearTimeout(saveTimer);
  const rec = currentWorksheet(), annot = currentAnnotator();
  if (!rec || !annot || !wsSession) return;
  rec.annotations = annot.items;
  rec.session = wsSession.toState();
  rec.lastPage = currentPageNumber();
  worksheets.update(rec).catch(err => console.warn('Could not save', err));
}
window.addEventListener('pagehide', flushSave);
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });

window.addEventListener('popstate', e => {
  if (e.state && e.state.ws) worksheets.get(e.state.ws).then(r => r && openRecord(r, { push: false }));
  else showHome();
});

async function importFile(blob, opts) {
  const hide = showBusy('Getting the worksheet ready…');
  try {
    const record = await worksheets.fromFile(blob, {
      ...opts,
      onProgress: (n, total) => setBusyText(`Laying out page ${n} of ${total}…`),
    });
    hide();
    await openRecord(record);
  } catch (err) {
    hide();
    toast(explain(err), 7000);
  }
}

/** Photos: crop each page; "Add another page" takes the next photo. */
async function photoFlow(firstBlob, { fullFrame, enhance, from }) {
  const canvases = [];
  let blob = firstBlob;
  while (blob) {
    let source;
    try {
      source = await blobToCanvas(blob);
    } catch {
      toast('That picture couldn’t be opened. Try a JPG or PNG.', 5000);
      break;
    }
    const result = await cropImage(source, { fullFrame, enhance, pageNumber: canvases.length + 1 });
    if (!result) break;
    canvases.push(result.canvas);
    blob = result.another ? await askNextPhoto(canvases.length + 1) : null;
  }
  if (!canvases.length) return;
  const hide = showBusy('Saving the worksheet…');
  try {
    const title = worksheets.defaultPhotoTitle(from === 'paste' ? 'Pasted picture' : from === 'file' ? 'Picture' : 'Photo');
    const record = await worksheets.fromCanvases(canvases, { from, title });
    hide();
    await openRecord(record);
  } catch (err) {
    hide();
    toast(explain(err), 6000);
  }
}

/** The camera can only open from a tap, so ask before taking the next page. */
function askNextPhoto(n) {
  return new Promise(resolve => {
    const dlg = $('#next-page');
    $('#next-page-title').textContent = `Ready for page ${n}?`;
    const take = $('#next-page-take'), finish = $('#next-page-finish');
    const cleanup = () => { take.onclick = finish.onclick = null; dlg.close(); };
    take.onclick = () => { const p = pickFile($('#file-photo')); cleanup(); resolve(p); };
    finish.onclick = () => { cleanup(); resolve(null); };
    dlg.showModal();
  });
}

async function openLink(link) {
  const sourceKey = link.type === 'drive' ? 'drive:' + link.id : link.url;
  const existing = await worksheets.findBySource(sourceKey, getSetting('studentName')).catch(() => null);
  if (existing) {
    toast('Opening your saved copy.');
    return openRecord(existing);
  }
  const hide = showBusy('Downloading the worksheet…');
  try {
    const file = link.type === 'drive' ? await fetchDrive(link) : await fetchUrl(link.url);
    hide();
    await importFile(file.blob, {
      name: file.name, type: file.type, title: link.title || file.name,
      from: link.type === 'drive' ? 'drive' : 'web', sourceKey,
    });
  } catch (err) {
    hide();
    toast(explain(err), 7000);
  }
}

/** A class QR code: connect this iPad so Send to teacher goes to that inbox. */
async function connectTeacher(teacher) {
  // Older links carry a key instead of a join code: inboxes from version 8 don't take those.
  if (!teacher.join || (teacher.expires && Date.now() > teacher.expires)) {
    toast('That class QR code has expired. Ask your teacher for a new one.', 6000);
    return false;
  }
  const have = classesIn(getSettings());
  const ask = `Connect this iPad to ${teacher.name}?\n\n` +
    (have.length ? `It keeps ${have.map(c => c.name).join(', ')} too. ` : '') +
    'Only say yes to a QR code or link your teacher gave you.';
  if (!confirm(ask)) return false;
  const hide = showBusy('Connecting to your teacher…');
  const result = await joinInbox(teacher.url, teacher.join);
  hide();
  if (!result.ok || !result.key || !result.scope) {
    toast(INBOX_ERRORS[result.ok ? 'bad-reply' : result.error] || 'Couldn’t connect: ' + result.error, 6000);
    return false;
  }
  const classes = Array.isArray(result.classes) ? result.classes : [];
  setSettings(addingMembership(getSettings(), { url: teacher.url, secret: String(result.key), scope: String(result.scope), label: String(result.label || teacher.name), classes }));
  renderTeacher();
  const count = classesIn(getSettings()).length;
  toast(!classes.length ? 'Connected. Your teacher hasn’t added any classes to this code yet.'
    : count > 1 ? 'Connected. When you send work, choose your class.'
      : `Connected. Your work will go to ${classes[0].name}.`, 5000);
  return true;
}

/**
 * Ask each teacher's inbox for its classes again (at most once a minute
 * unless forced), so classes the teacher added appear and removed ones go.
 */
let refreshing = null;
function refreshClassLists(force = false) {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const changes = await refreshMemberships(getSettings(), postJson, { force });
      if (changes) {
        setSettings(changes);
        renderTeacher();
        if (sendDialog.open) renderSendTeacher(false);
      }
    } catch (err) {
      console.warn('Could not check the class list', err);
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** Text from a QR code, a paste, or the page address. */
function handleLinkText(text) {
  const link = parseLink(text) || parseLink(firstLinkIn(text)); // also a link inside a longer message
  if (!link) {
    toast(/^https?:\/\//i.test(String(text).trim())
      ? 'That link isn’t a worksheet PagePal can open.'
      : 'That QR code isn’t a PagePal worksheet.', 5000);
    return false;
  }
  if (link.type === 'teacher') return connectTeacher(link.teacher);
  openLink(link);
  return true;
}

// ── "Get a worksheet" buttons ─────────────────────────
$('#btn-open').addEventListener('click', async () => {
  const file = await pickFile($('#file-open'));
  if (!file) return;
  if (/^image\//.test(file.type)) photoFlow(file, { fullFrame: true, enhance: false, from: 'file' });
  else importFile(file, { name: file.name, type: file.type, from: 'file' });
});

$('#btn-photo').addEventListener('click', async () => {
  const file = await pickFile($('#file-photo'));
  if (file) photoFlow(file, { fullFrame: false, enhance: true, from: 'camera' });
});

$('#btn-scan').addEventListener('click', async () => {
  const text = await scanQr();
  if (text) handleLinkText(text);
});

async function pasteFromClipboard() {
  if (!navigator.clipboard || !navigator.clipboard.read) {
    toast('Press Ctrl + V (or ⌘ + V) to paste.');
    return;
  }
  let items;
  try {
    items = await navigator.clipboard.read();
  } catch {
    toast('PagePal wasn’t allowed to paste. Press Ctrl + V (⌘ + V), or allow pasting when asked.', 5000);
    return;
  }
  for (const item of items) {
    const imageType = item.types.find(t => t.startsWith('image/'));
    if (imageType) {
      photoFlow(await item.getType(imageType), { fullFrame: true, enhance: false, from: 'paste' });
      return;
    }
  }
  for (const item of items) {
    if (item.types.includes('text/plain')) {
      const text = await (await item.getType('text/plain')).text();
      handleLinkText(text);
      return;
    }
  }
  toast('There’s no picture to paste. Copy a picture or a worksheet link first.', 5000);
}
$('#btn-paste').addEventListener('click', pasteFromClipboard);

// New page: lined, handwriting, grids… for students' own work.
const templateDialog = $('#template-dialog');
let templatePreviews = false;
$('#btn-new').addEventListener('click', () => {
  if (!templatePreviews) {
    $('#template-grid').innerHTML = TEMPLATES.map(t => `
      <button type="button" class="template-card" role="listitem" data-template="${t.id}">
        <img src="${renderTemplate(t.id, 0.12).toDataURL('image/png')}" alt="">
        <strong>${escapeHtml(t.name)}</strong><span>${escapeHtml(t.desc)}</span>
      </button>`).join('');
    templatePreviews = true;
  }
  $('#template-title').value = '';
  templateDialog.showModal();
});
$('#template-grid').addEventListener('click', async e => {
  const card = e.target.closest('[data-template]');
  if (!card) return;
  templateDialog.close();
  const hide = showBusy('Making your page…');
  try {
    const record = await worksheets.fromTemplate(card.dataset.template, $('#template-title').value.trim());
    hide();
    await openRecord(record);
  } catch (err) {
    hide();
    toast(explain(err), 5000);
  }
});
templateDialog.addEventListener('click', e => { if (e.target === templateDialog) templateDialog.close(); });

$('#viewer-add-page').addEventListener('click', async () => {
  const rec = currentWorksheet();
  if (!rec || !rec.template) return;
  flushSave();
  const hide = showBusy('Adding a page…');
  try {
    await worksheets.addTemplatePage(rec);
    const fresh = await worksheets.get(rec.id);
    await openWorksheet(fresh);
    resetTools();
    goToPage(fresh.pageCount);
    toast(`Page ${fresh.pageCount} added.`);
  } catch (err) {
    toast(explain(err), 5000);
  } finally {
    hide();
  }
});

// Ctrl/⌘ + V on the home screen (not while typing in a box).
document.addEventListener('paste', e => {
  if (!$('#home') || $('#home').hidden) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  const data = e.clipboardData;
  if (!data) return;
  const file = [...data.files].find(f => f.type.startsWith('image/') || f.type === 'application/pdf');
  if (file) {
    e.preventDefault();
    if (file.type === 'application/pdf') importFile(file, { name: file.name, type: file.type, from: 'paste' });
    else photoFlow(file, { fullFrame: true, enhance: false, from: 'paste' });
    return;
  }
  const text = data.getData('text/plain');
  if (text) { e.preventDefault(); handleLinkText(text); }
});

// ── Recent worksheets ──────────────────────────────────
function sentBadge(w) {
  if (!w.sentAt) {
    return (w.annotations || []).length ? '<span class="badge badge-todo">Not sent yet</span>' : '';
  }
  const day = new Date(w.sentAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
  return `<span class="badge badge-sent">${escapeHtml(w.sentHow || 'Sent')} ${day}${w.editedSinceSent ? ' · changed since' : ''}</span>`;
}
let thumbUrls = [];
async function renderRecent() {
  const list = $('#recent-list');
  let items = [];
  try { items = await worksheets.recentWithThumbs(); } catch { /* IndexedDB unavailable */ }
  thumbUrls.forEach(u => URL.revokeObjectURL(u));
  thumbUrls = [];
  list.innerHTML = '';
  for (const w of items) {
    const li = document.createElement('li');
    li.className = 'recent-item';
    const url = w.thumb ? URL.createObjectURL(w.thumb) : '';
    if (url) thumbUrls.push(url);
    const when = new Date(w.updatedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
    li.innerHTML = `
      <button class="recent-open" type="button">
        ${url ? `<img src="${url}" alt="">` : ''}
        <span class="recent-title">${escapeHtml(w.title)}</span>
        <span class="recent-date">${w.student ? escapeHtml(w.student) + ' · ' : ''}${w.pageCount} page${w.pageCount === 1 ? '' : 's'} · ${when}</span>
        ${sentBadge(w)}
      </button>
      <button class="recent-delete" type="button" aria-label="Delete ${escapeHtml(w.title)}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>
      </button>`;
    li.querySelector('.recent-open').addEventListener('click', () => openRecord(w));
    li.querySelector('.recent-delete').addEventListener('click', async () => {
      const unsent = !w.sentAt || w.editedSinceSent;
      if (!confirm(`Delete “${w.title}” from this iPad?${unsent ? '\n\nIt hasn’t been sent to your teacher yet.' : ''}`)) return;
      await worksheets.remove(w.id);
      renderRecent();
    });
    list.appendChild(li);
  }
  $('#recent-empty').hidden = items.length > 0;
}

// ── Clear old worksheets (Settings) ───────────────────
// Deletes saved worksheets from this iPad. Anything not yet sent (or changed
// since it was sent) is named first, so nothing is lost by accident.
const isUnsent = w => !w.sentAt || !!w.editedSinceSent;

$('#btn-clear-worksheets').addEventListener('click', async () => {
  let all = [];
  try { all = await worksheets.all(); } catch { /* IndexedDB unavailable */ }
  if (!all.length) { toast('There are no worksheets on this iPad.', 3000); return; }
  const unsent = all.filter(isUnsent);
  const dlg = $('#clear-dialog');
  const n = all.length;
  $('#clear-text').textContent = unsent.length
    ? `${unsent.length === n ? (n === 1 ? 'This worksheet hasn’t' : `None of these ${n} worksheets have`) : `${unsent.length} of the ${n} worksheets haven’t`} been sent to a teacher yet:`
    : `Delete all ${n} worksheet${n === 1 ? '' : 's'} from this iPad? They’ve all been sent.`;
  const list = $('#clear-unsent');
  list.innerHTML = '';
  unsent.slice(0, 30).forEach(w => {
    const li = document.createElement('li');
    li.textContent = w.title + (w.student ? ` (${w.student})` : '') + (w.sentAt ? ' — changed since it was sent' : '');
    list.append(li);
  });
  if (unsent.length > 30) { const li = document.createElement('li'); li.textContent = `…and ${unsent.length - 30} more`; list.append(li); }
  list.hidden = !unsent.length;
  $('#clear-keep').hidden = !unsent.length || unsent.length === n;
  $('#clear-all').textContent = unsent.length ? 'Delete all, including unsent' : 'Delete all';
  dlg.returnValue = '';
  dlg.showModal();
  const choice = await new Promise(resolve => dlg.addEventListener('close', () => resolve(dlg.returnValue), { once: true }));
  if (choice !== 'all' && choice !== 'keep') return;
  const doomed = choice === 'all' ? all : all.filter(w => !isUnsent(w));
  for (const w of doomed) { try { await worksheets.remove(w.id); } catch { /* keep going */ } }
  renderRecent();
  toast(`Deleted ${doomed.length} worksheet${doomed.length === 1 ? '' : 's'}.` +
    (choice === 'keep' ? ` Kept ${unsent.length} not yet sent.` : ''), 4000);
});

// ── Worksheet viewer and its Send dialog ──────────────
const sendDialog = $('#send-dialog');
const worksheetAnswer = () => (currentAnnotator() ? answerText(currentAnnotator().items) : '');
const worksheetWork = () => ({ session: wsSession, answer: worksheetAnswer(), pageImages });

function renderStatsInto(el, session, answer) {
  const st = session.stats(answer);
  const items = [
    ['Time working', fmtDuration(st.workingSecs)],
    ['Words', st.wordsWritten],
    ['Typed', st.typed],
    ['Spoken', st.dictated],
    ['Listened', st.listens],
  ];
  el.innerHTML = items.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
}

initViewer({
  onBack: backToHome,
  annotations: {
    onChange: () => {
      if (wsSession) wsSession.activity();
      const rec = currentWorksheet();
      if (rec && rec.sentAt) rec.editedSinceSent = true;
      scheduleSave(); updateTools();
    },
    onSelect: () => updateTools(),
    onTypedWord: word => { if (wsSession) wsSession.logWord(word, 'typed'); },
    onLongPress: spot => showPageMenu(spot),
    // The size last tapped for text, stamps or drawing is where new ones start.
    get sizeLevels() { return getSetting('sizeLevels'); },
    onSizeLevel: (kind, level) => {
      setSetting('sizeLevels', { ...getSetting('sizeLevels'), [kind]: level });
      updateTools();
    },
    onBlankTap: () => {
      // A gentle reminder, not every time.
      if (Date.now() - lastBlankHint < 8000) return;
      lastBlankHint = Date.now();
      toast('Press and hold to write here.', 2500);
    },
    onHighlight: ({ page, points, size }) => hearSwipe(page, points, size),
  },
  onSend: () => {
    if (!wsSession) return;
    flushSave();
    if (currentAnnotator()) currentAnnotator().deselect();
    const ws = currentWorksheet();
    wsSession.worksheet = ws ? ws.title : wsSession.worksheet;
    $('#sd-student').value = wsSession.student || '';
    $('#sd-worksheet').value = wsSession.worksheet || '';
    $('#sd-name-hint').hidden = !worksheets.isPlaceholderTitle(wsSession.worksheet);
    renderStatsInto($('#send-dialog-stats'), wsSession, worksheetAnswer());
    renderSendTeacher();
    sendDialog.showModal();
  },
});

// Both names go into the file names and the teacher's folders, so they're
// editable right here, just before sending.
$('#sd-student').addEventListener('input', e => setWorkStudent(e.target.value));
$('#sd-worksheet').addEventListener('change', async e => {
  const t = e.target.value.trim();
  if (!t) return;
  await renameCurrent(t);
  wsSession.worksheet = t;
  $('#sd-name-hint').hidden = !worksheets.isPlaceholderTitle(t);
});

/** Both names filled in? Otherwise point at the empty one. */
function namesReady() {
  const who = $('#sd-student'), what = $('#sd-worksheet');
  if (!who.value.trim()) { toast('Type your name first, so your teacher knows it’s yours.'); who.focus(); return false; }
  if (!what.value.trim()) { toast('Give the worksheet a name.'); what.focus(); return false; }
  if (what.value.trim() !== wsSession.worksheet) { renameCurrent(what.value); wsSession.worksheet = what.value.trim(); }
  return true;
}

/** Remember that this worksheet went somewhere, for the "My worksheets" list. */
function markSent(how, cls) {
  const rec = currentWorksheet();
  if (!rec) return;
  rec.sentAt = Date.now();
  rec.sentHow = how;
  if (cls) rec.sentClass = classKey(cls); // re-sends go to the same class
  rec.editedSinceSent = false;
  flushSave();
}

let lastBlankHint = 0;

// ── Hear: swipe over words to have them read aloud ─────
let hearRun = 0;
async function hearSwipe(page, points, size) {
  tts.unlock(); // still inside the swipe's touch: lets iPads speak a moment later
  const run = ++hearRun;
  tts.stop();
  if (viewerDictation) viewerDictation.abort();
  const status = setTimeout(() => showReading(true), 250); // only if it takes a moment
  let words = [];
  try {
    words = await wordsInSwipe(page, points, size);
  } catch (err) {
    console.warn('Could not read that area', err);
    toast(navigator.onLine === false
      ? 'Reading words needs PagePal to have been online once. Try again with wifi.'
      : `Couldn’t read the words there. Try again. (Details: ${errorDetail(err)})`, 9000);
    clearHeard();
    return;
  } finally {
    clearTimeout(status);
    showReading(false);
  }
  if (run !== hearRun) return; // another swipe since
  if (!words.length) {
    toast('No words found there. Swipe right along the words.', 3500);
    setTimeout(() => { if (run === hearRun) clearHeard(); }, 1200);
    return;
  }
  const said = words.map(w => speakable(w.t));
  if (wsSession) wsSession.logListen(said.join(' ').replace(/[^\p{L}\p{N}' -]/gu, '').trim(), words.length === 1 ? 'word' : 'block');
  highlightHeard(0);
  tts.readWords(said, { onWord: k => { if (run === hearRun) highlightHeard(k); } });
}

// Leaving PagePal (switching app or tab): stop reading aloud and free the
// text reader's memory straight away (see releaseReader).
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  tts.stop();
  releaseReader();
});
window.addEventListener('pagehide', () => releaseReader());

tts.onSpeakingChange(on => {
  if (on) hideToast(); // so the Stop button isn't hidden behind a message
  $('#speak-stop').hidden = !on;
  if (!on) clearHeard();
});
$('#speak-stop').addEventListener('click', () => tts.stop());

function showReading(on) {
  $('#text-status-msg').textContent = 'Reading the words…';
  $('#text-status').classList.toggle('busy', on);
  $('#text-status').hidden = !on;
}

async function runSend(fn, work, button, how) {
  if (!namesReady()) return;
  if (sendDialog.open) sendDialog.close();
  button.disabled = true;
  const hide = showBusy('Getting your work ready…');
  try {
    const result = await fn(work);
    if (result === true || result === 'shared' || result === 'saved') markSent(how, work.sentClass);
  } catch (err) {
    console.warn(err);
    toast('Something went wrong. Try again.', 5000);
  } finally {
    hide();
    button.disabled = false;
  }
}

$('#sd-share').addEventListener('click', e => runSend(shareWork, worksheetWork(), e.currentTarget, 'Shared'));
$('#sd-save').addEventListener('click', e => runSend(saveWork, worksheetWork(), e.currentTarget, 'Saved'));
$('#sd-email').addEventListener('click', () => {
  if (!namesReady()) return;
  sendDialog.close();
  emailSummary(worksheetWork());
});
$('#sd-teacher').addEventListener('click', e => {
  const cls = sendClass();
  if (!cls) { toast('Choose your class first.', 3000); $('#sd-class').focus(); return; }
  const work = { ...worksheetWork(), sentClass: cls };
  runSend(async w => {
    const result = await sendToTeacher(w, cls);
    if (result === true) setSettings({ lastClass: classKey(cls) }); // the class used last
    else if (result === 'no-class' || result === 'wrong-code') refreshClassLists(true);
    return result === true;
  }, work, e.currentTarget, 'Sent');
});
sendDialog.addEventListener('click', e => { if (e.target === sendDialog) sendDialog.close(); });
$('#sd-connect').addEventListener('click', async () => {
  sendDialog.close();
  const text = await scanQr();
  if (text && (await handleLinkText(text)) && classesIn(getSettings()).length) $('#viewer-send').click(); // back to Send, now with the class
});

// ── Answer tools on the worksheet ─────────────────────
let colorIndex = 0;

/** 'text' (tapping the page types) or 'draw' (finger draws until Done). */
/** 'text' (press and hold adds things), 'draw' (finger draws) or 'hear' (finger highlights words to hear). */
let drawMode = 'pen'; // pen, line or erase, while drawing

function setTool(tool) {
  const annot = currentAnnotator();
  if (annot) { annot.setTool(tool); annot.setDrawMode(drawMode); }
  $('#draw-bar').hidden = tool !== 'draw';
  $('#hear-bar').hidden = tool !== 'hear';
  $('#tool-add').classList.toggle('active', tool === 'draw');
  $('#tool-hear').classList.toggle('active', tool === 'hear');
  if (tool !== 'hear') clearHeard();
}

function startHearing() {
  tts.unlock();
  setTool('hear');
  toast('Swipe your finger along the words you want to hear.', 3500);
}
$('#hear-done').addEventListener('click', () => { tts.stop(); setTool('text'); });

function startDrawing() {
  setDrawMode('pen');
  setTool('draw');
  toast('Draw with your finger. Two fingers still zoom.', 3000);
}

/** Pen, straight line or eraser (the buttons in the drawing bar). */
function setDrawMode(mode) {
  drawMode = mode;
  document.querySelectorAll('#draw-bar .draw-mode').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  const annot = currentAnnotator();
  if (annot) annot.setDrawMode(mode);
}
document.querySelectorAll('#draw-bar .draw-mode').forEach(b => b.addEventListener('click', () => setDrawMode(b.dataset.mode)));

// The drawing, Hear, Listening and Stop reading bars sit at the top of the
// page, just under PagePal's own bars: at the bottom, Safari's toolbar and
// messages can cover them.
function placeTopBars() {
  let top = 0;
  document.querySelectorAll('.viewer-bar, .viewer-tools').forEach(el => {
    const r = el.getBoundingClientRect();
    if (r.height && r.top < window.innerHeight / 2) top = Math.max(top, r.bottom);
  });
  document.documentElement.style.setProperty('--bar-top', (top || 64) + 10 + 'px');
}
window.addEventListener('resize', placeTopBars);
if (window.visualViewport) window.visualViewport.addEventListener('resize', placeTopBars);
new MutationObserver(placeTopBars).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
placeTopBars();

$('#draw-done').addEventListener('click', () => setTool('text'));
$('#draw-undo').addEventListener('click', () => currentAnnotator() && currentAnnotator().undo());
$('#draw-color').addEventListener('click', () => $('#tool-color').click());
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && (!$('#draw-bar').hidden || !$('#hear-bar').hidden)) setTool('text');
});

// "Add" opens the long-press menu, for keyboards, switch access and anyone
// who hasn't discovered long press. Items go near the top of what's on screen.
$('#tool-add').addEventListener('click', () => {
  if (!$('#draw-bar').hidden || !$('#hear-bar').hidden) { setTool('text'); return; }
  const spot = visibleSpot();
  if (!spot) return;
  const r = $('#tool-add').getBoundingClientRect();
  // Centre of what's on screen; the student can drag it from there.
  showPageMenu({ page: spot.page, fx: 0.42, fy: Math.min(0.92, spot.y + 0.2), clientX: r.left + r.width / 2, clientY: r.bottom + 8, below: true });
});

function showColor() {
  $('#tool-color').style.setProperty('--swatch', COLORS[colorIndex]);
  $('#draw-color').style.setProperty('--swatch', COLORS[colorIndex]);
  $('#tool-color').setAttribute('aria-label', 'Colour: ' + COLOR_NAMES[colorIndex]);
}

function resetTools() {
  colorIndex = 0;
  showColor();
  setTool('text');
  updateTools();
}

function updateTools() {
  const annot = currentAnnotator();
  const sel = annot && annot.selected;
  // Phones show size/colour/delete only while something is selected.
  if (sel) $('#viewer').dataset.selected = ''; else delete $('#viewer').dataset.selected;
  $('#tool-delete').disabled = !sel;
  const level = sel && annot ? annot.levelOf(sel) : -1;
  [0, 1, 2].forEach(i => {
    const b = $('#tool-size-' + i);
    b.disabled = !sel;
    b.classList.toggle('active', i === level);
    b.setAttribute('aria-pressed', i === level ? 'true' : 'false');
  });
  $('#tool-smaller').disabled = !(sel && annot.canResize(-1));
  $('#tool-bigger').disabled = !(sel && annot.canResize(1));
  $('#tool-undo').disabled = !(annot && annot.canUndo());
  $('#tool-redo').disabled = !(annot && annot.canRedo());
  $('#tool-hear').disabled = !annot;
  if (sel) {
    const i = COLORS.indexOf(sel.color);
    if (i >= 0) { colorIndex = i; showColor(); }
  }
}

$('#tool-color').addEventListener('click', () => {
  colorIndex = (colorIndex + 1) % COLORS.length;
  showColor();
  if (currentAnnotator()) currentAnnotator().setColor(COLORS[colorIndex]);
});
[0, 1, 2].forEach(i => $('#tool-size-' + i).addEventListener('click', () => currentAnnotator() && currentAnnotator().setLevel(i)));
$('#tool-smaller').addEventListener('click', () => { if (currentAnnotator()) { currentAnnotator().resize(-1); updateTools(); } });
$('#tool-bigger').addEventListener('click', () => { if (currentAnnotator()) { currentAnnotator().resize(1); updateTools(); } });
$('#tool-delete').addEventListener('click', () => currentAnnotator() && currentAnnotator().deleteSelected());
$('#tool-done').addEventListener('click', () => {
  const annot = currentAnnotator();
  if (!annot) return;
  if (document.activeElement && document.activeElement.tagName === 'TEXTAREA') document.activeElement.blur(); // closes the keyboard
  annot.deselect();
});
$('#tool-undo').addEventListener('click', () => currentAnnotator() && currentAnnotator().undo());
$('#tool-redo').addEventListener('click', () => currentAnnotator() && currentAnnotator().redo());
// Keep the keyboard open: tapping a tool shouldn't take focus from the answer box.
document.querySelectorAll('.viewer-tools button').forEach(b => {
  b.addEventListener('pointerdown', e => e.preventDefault());
});

// Hear: with an answer box selected, read that answer; otherwise switch to
// the highlighter, to swipe over words on the worksheet.
$('#tool-hear').addEventListener('click', () => {
  const annot = currentAnnotator();
  if (!annot || !wsSession) return;
  if (!$('#hear-bar').hidden) { tts.stop(); setTool('text'); return; }
  const sel = annot.selected;
  const text = sel && sel.type === 'text' ? (sel.text || '').trim() : '';
  if (text) {
    wsSession.logListen(text, 'answer');
    tts.speak(text);
    scheduleSave();
    return;
  }
  startHearing();
});

// Talk (from the press-and-hold menu): words go into the answer box made
// for them (or the selected one, or a new one).
let viewerDictation = null;
// In a Home Screen app on iPad, Apple turns off speech recognition for
// websites, so Talk opens the answer box and points to the keyboard's 🎤.
const keyboardTalk = dictationStatus() === 'home-screen';
if (keyboardTalk) {
  // Talk stays in the menu (see the page menu's click handler).
} else if (dictationStatus() !== 'ok') {
  // No speech recognition in this browser: don't offer Talk.
  $('#page-menu [data-add="talk"]').hidden = true;
} else {
  viewerDictation = new Dictation({
    onPreview: text => { $('#viewer-mic-preview').textContent = text || ''; },
    onState: on => {
      $('#talk-stop').hidden = !on;
      if (!on) talkToggle = false;
      if (on) { tts.stop(); if (wsSession) wsSession.logEvent('dictation_start'); }
    },
    onResult: text => {
      const annot = currentAnnotator();
      if (!annot || !wsSession) return;
      if (!annot.insertText(text)) {
        const spot = visibleSpot();
        annot.addText(spot.page, spot.x, spot.y, text, { said: true });
        toast('Your words went into a new box. Drag it to where the answer goes.', 4000);
      }
      wsSession.logPhrase(text, 'dictated');
      scheduleSave();
      // Read back what was heard, so the student can check it.
      wsSession.logEvent('dictation_readback');
      tts.speak(text);
    },
    onEmpty: () => {
      if (wsSession) wsSession.logEvent('dictation_retry');
      toast('I didn’t catch that. Press and hold, then choose Talk to try again.');
    },
    onError: msg => toast(msg, 5000),
  });
}

// ── Explanations for the save / send options ──────────
// Each option gets a one-line hint underneath, and an ⓘ button that opens
// the full "how it works and what is sent" (hover shows it on computers).
let helpCount = 0;
function addSendHelp(btn, key) {
  const help = SEND_HELP[key];
  const id = 'send-info-' + (++helpCount);
  const wrap = document.createElement('div');
  wrap.className = 'send-option';
  const row = document.createElement('div');
  row.className = 'send-row';
  const info = document.createElement('button');
  info.type = 'button';
  info.className = 'info-btn';
  info.textContent = 'i';
  info.setAttribute('aria-expanded', 'false');
  info.setAttribute('aria-controls', id);
  info.setAttribute('aria-label', 'How does this work, and what is sent?');
  info.title = help.details.join('\n\n');
  btn.title = help.hint;
  const hint = document.createElement('p');
  hint.className = 'send-hint';
  hint.textContent = help.hint;
  const details = document.createElement('div');
  details.className = 'send-info';
  details.id = id;
  details.hidden = true;
  help.details.forEach(t => { const p = document.createElement('p'); p.textContent = t; details.appendChild(p); });
  info.addEventListener('click', () => {
    const open = details.hidden;
    details.hidden = !open;
    info.setAttribute('aria-expanded', String(open));
  });
  btn.replaceWith(wrap);
  row.append(btn, info);
  wrap.append(row, hint, details);
}
[['#sd-teacher', 'teacher'], ['#sd-share', 'share'], ['#sd-email', 'email'], ['#sd-save', 'save']]
  .forEach(([sel, key]) => addSendHelp($(sel), key));

// ── No browser right-click menu ───────────────────────
// Press-and-hold on a Windows touch screen (or a right-click) would open the
// browser's own menu (Save image, Copy…) over pages, stamps and drawings.
// PagePal has its own menu instead. Text boxes keep theirs, for Paste and
// spelling suggestions.
document.addEventListener('contextmenu', e => {
  const t = e.target;
  if (t && t.closest && t.closest('textarea, input, [contenteditable="true"]')) return;
  e.preventDefault();
});

// ── Long-press menu on the page ───────────────────────
const pageMenu = $('#page-menu');
let menuSpot = null;

function showPageMenu(spot) {
  menuSpot = spot;
  pageMenu.hidden = false;
  // Next to the finger, kept on screen.
  const w = pageMenu.offsetWidth, h = pageMenu.offsetHeight;
  const x = Math.min(window.innerWidth - w - 8, Math.max(8, spot.clientX - w / 2));
  let y = spot.below ? spot.clientY : spot.clientY - h - 16;
  if (y < 8) y = spot.clientY + 20;
  pageMenu.style.left = x + 'px';
  pageMenu.style.top = Math.min(window.innerHeight - h - 8, y) + 'px';
  pageMenu.querySelector('button').focus({ preventScroll: true });
}
function hidePageMenu() { pageMenu.hidden = true; menuSpot = null; }

document.addEventListener('pointerdown', e => {
  if (!pageMenu.hidden && !pageMenu.contains(e.target)) hidePageMenu();
}, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !pageMenu.hidden) hidePageMenu(); });
window.addEventListener('resize', hidePageMenu);
$('#viewer-scroll').addEventListener('scroll', () => { if (!pageMenu.hidden) hidePageMenu(); }, { passive: true });

pageMenu.addEventListener('click', e => {
  const btn = e.target.closest('[data-add]');
  const annot = currentAnnotator();
  if (!btn || !menuSpot || !annot) return;
  const { page, fx, fy } = menuSpot;
  const what = btn.dataset.add;
  hidePageMenu();
  if (what === 'draw') {
    startDrawing();
  } else if (what === 'talk' && keyboardTalk) {
    setTool('text');
    annot.placeAt('text', page, fx, fy); // focuses the box, so the keyboard opens
    if (wsSession) wsSession.logEvent('keyboard_dictation_hint');
    toast('Tap the microphone 🎤 on the keyboard, then talk. Tap it again when you’ve finished.', 7000);
  } else if (what === 'talk') {
    setTool('text');
    annot.placeAt('text', page, fx, fy, { focus: false });
    startTalking();
  } else {
    setTool('text');
    annot.placeAt(what, page, fx, fy);
  }
});

// "Talk" from the menu: listen until Stop is tapped (no holding needed).
let talkToggle = false;
function startTalking() {
  if (!viewerDictation) { toast('Talking isn’t available in this browser. Try Safari on iPad, or Chrome.', 5000); return; }
  talkToggle = true;
  viewerDictation.start();
}
$('#talk-stop').addEventListener('click', () => {
  tts.unlock(); // inside the tap: lets the iPad read the words back a moment later
  if (viewerDictation) viewerDictation.stop();
});

// ── Settings dialog ────────────────────────────────────
const dialog = $('#settings');
const modeSel = $('#set-mode');
const voiceSel = $('#set-voice');
const rateInput = $('#set-rate');
const rateOut = $('#set-rate-out');

modeSel.innerHTML = Object.entries(DISPLAY_MODES)
  .map(([k, m]) => `<option value="${k}">${escapeHtml(m.label)}</option>`).join('');
modeSel.value = settings.displayMode;
const showModeDesc = () => { $('#set-mode-desc').textContent = DISPLAY_MODES[modeSel.value].desc; };
showModeDesc();
modeSel.addEventListener('change', () => {
  setSetting('displayMode', applyDisplayMode(modeSel.value));
  showModeDesc();
  // Never chose a font? Keep the one this colour mode comes with.
  if (!getSetting('readFont')) $('#tool-font').value = applyFont(fontKey('', modeSel.value));
});

// The font drop-down, at the top of the worksheet.
const fontSel = $('#tool-font');
fontSel.innerHTML = Object.entries(FONTS).map(([k, f]) => `<option value="${k}">${escapeHtml(f.label)}</option>`).join('');
fontSel.value = fontKey(settings.readFont, settings.displayMode);
fontSel.addEventListener('change', () => {
  setSetting('readFont', applyFont(fontSel.value));
  const annot = currentAnnotator();
  if (annot) document.fonts.ready.then(() => annot.relayout()); // boxes re-fit the new letters
});

tts.onVoicesChanged(voices => {
  const chosen = getSetting('voiceName');
  voiceSel.innerHTML = '<option value="">Best available</option>' + voices
    .map(v => `<option value="${escapeHtml(v.name)}">${escapeHtml(v.name)} (${escapeHtml(v.lang)})</option>`).join('');
  voiceSel.value = voices.some(v => v.name === chosen) ? chosen : '';
});
voiceSel.addEventListener('change', () => {
  setSetting('voiceName', voiceSel.value);
  tts.setVoice(voiceSel.value);
  tts.speak('Hello! This is my reading voice.');
});

const showRate = () => { rateOut.textContent = Number(rateInput.value).toFixed(2) + '×'; };
rateInput.value = settings.speechRate;
showRate();
rateInput.addEventListener('input', () => {
  showRate();
  setSetting('speechRate', Number(rateInput.value));
  tts.setRate(rateInput.value);
});
$('#btn-test-voice').addEventListener('click', () => tts.speak('This is how fast I will read.'));

const emailInput = $('#set-teacher-email');
emailInput.value = settings.teacherEmail || '';
emailInput.addEventListener('change', () => setSetting('teacherEmail', emailInput.value.trim()));


/**
 * The Send dialog's class: none → "Connect to my teacher"; one → "Send to …";
 * several → a "My class" list. The worksheet remembers the class it was sent
 * to; otherwise a shared iPad makes the student choose (never a guess).
 */
function renderSendTeacher(check = true) {
  if (check) refreshClassLists();
  const classes = classesIn(getSettings());
  const sel = $('#sd-class');
  const keep = sel.value;
  $('#sd-teacher').hidden = !classes.length;
  $('#sd-connect').hidden = !!classes.length;
  $('#sd-class-row').hidden = classes.length < 2;
  if (classes.length < 2) { sel.innerHTML = ''; updateSendButton(); return; }
  const rec = currentWorksheet();
  const remembered = rec && rec.sentClass && classes.some(c => classKey(c) === rec.sentClass) ? rec.sentClass : '';
  const chosen = classes.some(c => classKey(c) === keep) ? keep : remembered;
  sel.innerHTML = '<option value="">Choose your class…</option>' +
    classes.map(c => `<option value="${escapeHtml(classKey(c))}">${escapeHtml(c.name)}</option>`).join('');
  sel.value = chosen;
  updateSendButton();
}

/** The class the student is sending to, or null if they still need to choose. */
function sendClass() {
  const classes = classesIn(getSettings());
  if (classes.length === 1) return classes[0];
  return findClass(getSettings(), $('#sd-class').value);
}

function updateSendButton() {
  const cls = sendClass();
  $('#sd-teacher').textContent = cls ? `Send to ${cls.name}` : 'Send to my teacher';
}
$('#sd-class').addEventListener('change', updateSendButton);

/** Settings › Classes on this iPad: one line per class code joined, with its classes. */
function renderTeacher() {
  const memberships = membershipsIn(getSettings());
  const list = $('#set-classes');
  list.innerHTML = '';
  $('#set-teacher-status').hidden = memberships.length > 0;
  memberships.forEach(m => {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.className = 'class-name';
    const what = describeMembership(m);
    text.textContent = what;
    if (!m.scope.startsWith('class:') && m.classes.length && !m.stale) {
      const names = document.createElement('small');
      names.className = 'class-names';
      names.textContent = m.classes.map(c => c.name).join(', ');
      text.append(document.createElement('br'), names);
    }
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'tool-btn quiet';
    del.textContent = 'Remove';
    del.setAttribute('aria-label', `Remove ${what}`);
    del.addEventListener('click', () => {
      if (!confirm(`Remove ${what} from this iPad?\n\nWork can’t be sent to these classes from this iPad until their class QR code or link is added again.`)) return;
      setSettings(removingMembership(getSettings(), membershipKey(m)));
      renderTeacher();
    });
    li.append(text, del);
    list.append(li);
  });
  $('#btn-connect-teacher').textContent = memberships.length ? 'Add another class: scan its QR code' : 'Add a class: scan its QR code';
}
renderTeacher();
refreshClassLists();
// Another tab (Classroom Inbox's join page, or Word Helper) changed the classes.
onSettingChange(name => {
  if (name !== 'memberships') return;
  renderTeacher();
  if (sendDialog.open) renderSendTeacher();
});
$('#btn-connect-teacher').addEventListener('click', async () => {
  dialog.close();
  const text = await scanQr();
  if (text) handleLinkText(text);
});
async function connectFromPastedLink() {
  const box = $('#set-teacher-link');
  const text = box.value.trim();
  if (!text) { toast('Paste the class link your teacher shared first.', 4000); box.focus(); return; }
  const link = parseLink(text) || parseLink(firstLinkIn(text));
  if (!link || link.type !== 'teacher') {
    toast('That isn’t a class link. Copy the whole link your teacher shared (it has ?teacher= in it), then paste it again.', 6000);
    return;
  }
  if (await connectTeacher(link.teacher)) box.value = '';
}
$('#btn-teacher-link').addEventListener('click', connectFromPastedLink);
$('#set-teacher-link').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); connectFromPastedLink(); } });

$('#app-version').textContent = 'v' + APP_VERSION;
$('#home-version').textContent = 'v' + APP_VERSION; // small print beside the name on the home screen
$('#btn-settings').addEventListener('click', () => dialog.showModal());
dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });

// ── Install to Home Screen, offline support ────────────
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installCard = $('#install-card');
const installBtn = $('#btn-install');
let installPrompt = null;

if (!standalone) {
  if (isIOS) {
    installCard.hidden = false;
    $('#install-text').textContent =
      'Add PagePal to your Home Screen so your work is kept safe: tap the Share button at the top of Safari, then “Add to Home Screen”.';
  }
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    installPrompt = e;
    installCard.hidden = false;
    installBtn.hidden = false;
  });
  installBtn.addEventListener('click', async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
    installCard.hidden = true;
  });
}
window.addEventListener('appinstalled', () => { installCard.hidden = true; });

requestPersistence();

const secure = location.protocol === 'https:' || location.hostname === 'localhost';
if ('serviceWorker' in navigator && secure) {
  navigator.serviceWorker.register('sw.js').catch(err => console.warn('Service worker not registered', err));
}

// ── Start-up: links in the address (from a QR code), or a worksheet to reopen ──
(async () => {
  await renderRecent();
  if (location.search) {
    const href = location.href;
    history.replaceState(null, '', location.pathname); // tidy the address bar
    if (parseLink(href)) handleLinkText(href);
    return;
  }
  const m = location.hash.match(/^#ws=(.+)$/);
  if (m) {
    const record = await worksheets.get(decodeURIComponent(m[1])).catch(() => null);
    history.replaceState(null, '', location.pathname);
    if (record) openRecord(record);
  }
})();

// Tells the start-up check in the page that the code loaded.
// Ask the browser to keep saved worksheets, so unfinished work isn't cleared
// to free up space. (Safari may still clear it after 7 days without a visit
// unless PagePal is added to the Home Screen.)
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// Fetch the text-recognition files once the app has settled, so worksheets
// can be read aloud offline later. Only when PagePal runs as the installed
// app or the service worker is ready (so the files are kept).
setTimeout(() => {
  if (navigator.serviceWorker && navigator.serviceWorker.controller) warmUpOcr();
}, 20000);

window.__pagepalReady = true;
