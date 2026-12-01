'use strict';
const $ = id => document.getElementById(id);
const prefix = 'hkls.mandarin.v1.';
const fallback = new Map();
let memoryOnly = false;
function storageError() {
  memoryOnly = true;
  $('storage').hidden = false;
}
function load(key, initial) {
  try {
    const raw = memoryOnly ? fallback.get(key) : localStorage.getItem(prefix + key);
    if (!raw) return initial;
    fallback.set(key, raw);
    return JSON.parse(raw);
  } catch { storageError(); return fallback.has(key) ? JSON.parse(fallback.get(key)) : initial; }
}
function save(key, value) {
  const raw = JSON.stringify(value);
  fallback.set(key, raw);
  if (!memoryOnly) try { localStorage.setItem(prefix + key, raw); } catch { storageError(); }
}
function element(name, text, cls) {
  const node = document.createElement(name);
  if (cls) node.className = cls;
  node.textContent = text;
  return node;
}

const cards = words.flatMap(w => ['read','speak'].map(dir => ({w, dir, id: w.id + '.' + dir})));
const index = new Map(cards.map(c => [c.id, c]));
const prefs = load('settings', {mode:'review', direction:'both', lesson:'all'});
prefs.newPerDay ??= 20;
prefs.retention ??= 0.9;
prefs.autoplay ??= true;
$('direction').value = prefs.direction;
$('newPerDay').value = prefs.newPerDay;
$('retention').value = prefs.retention;
$('autoplay').checked = prefs.autoplay;

/* ---------- scheduling: FSRS-5 with its default weights ----------
   Each card keeps a stability s (days until recall drops to 90%) and a difficulty d (1 to 10).
   A rating updates both, and the next interval is however long it takes recall to fall to the target. */
const W = [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
           1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621];
const DECAY = -0.5, FACTOR = 19 / 81, day = 86400000, minute = 60000;
const clampD = d => Math.min(10, Math.max(1, d));
const startD = grade => clampD(W[4] - Math.exp(W[5] * (grade - 1)) + 1);
// days roll over at 4am, so a late-night session still counts as the same day
function dayStart(time) {
  const d = new Date(time - 4 * 3600000);
  d.setHours(0, 0, 0, 0);
  return d.getTime() + 4 * 3600000;
}
// grade: 1 Again, 2 Hard, 3 Good, 4 Easy
function memory(record, grade, now) {
  if (!record) return {s: W[grade - 1], d: startD(grade)};
  const {s, d} = record;
  const elapsed = Math.max(0, Math.round((dayStart(now) - dayStart(record.at)) / day));
  const recall = Math.pow(1 + FACTOR * elapsed / s, DECAY);
  const nextD = clampD(W[7] * startD(4) + (1 - W[7]) * (d - W[6] * (grade - 3) * (10 - d) / 9));
  let nextS;
  if (elapsed < 1) nextS = s * Math.exp(W[17] * (grade - 3 + W[18]));
  else if (grade === 1) nextS = Math.min(s, W[11] * Math.pow(d, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp(W[14] * (1 - recall)));
  else nextS = s * (1 + Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) * (Math.exp(W[10] * (1 - recall)) - 1)
    * (grade === 2 ? W[15] : 1) * (grade === 4 ? W[16] : 1));
  return {s: Math.max(0.01, nextS), d: nextD};
}
function schedule(record, grade, now, fuzz) {
  const next = memory(record, grade, now);
  const learning = !record || record.span < day;
  const days = g => Math.min(36500, Math.max(1, Math.round(
    memory(record, g, now).s / FACTOR * (Math.pow(prefs.retention, 1 / DECAY) - 1))));
  let span, due;
  if (grade === 1) span = minute;
  else if (grade === 2 && learning) span = 10 * minute;
  if (span) due = now + span;
  else {
    // keep Hard < Good < Easy even when the model puts them on the same day
    const hard = days(2), good = learning ? days(3) : Math.max(days(3), hard + 1), easy = Math.max(days(4), good + 1);
    let n = grade === 2 ? hard : grade === 3 ? good : easy;
    if (fuzz && n >= 3) n = Math.max(2, Math.round(n * (0.95 + Math.random() * 0.1)));   // stops cards bunching up
    span = n * day;
    due = dayStart(now) + span;
  }
  return {s: next.s, d: next.d, span, due, at: now, first: record ? record.first || 0 : now};
}
// records saved before FSRS only have an interval: start them from that
function known(record) {
  if (!record || record.s != null) return record;
  return {...record, s: Math.max(0.1, record.span / day), d: startD(3), at: record.at || record.due - record.span, first: record.first || 0};
}
function spanText(ms) {
  if (ms < day) return Math.round(ms / minute) + 'm';
  const n = Math.round(ms / day);
  return n < 31 ? n + 'd' : n < 365 ? (n / 30.4).toFixed(1) + 'mo' : (n / 365).toFixed(1) + 'y';
}

/* ---------- lessons ---------- */
const lessonNames = {
  Lesson_1: 'Lesson 1: Greetings',
  Lesson_2: 'Lesson 2: Names',
  Lesson_3: 'Lesson 3: Languages',
  Lesson_4: 'Lesson 4: Dates',
  Lesson_6: 'Lesson 6: Time & routine',
  Lesson_7: 'Lesson 7: Address & telephone',
  Lesson_7_Key_Sentences: 'Lesson 7: Key sentences',
  Lesson_7_Supplementary: 'Lesson 7: Supplementary',
  Revision_p39: 'Revision, page 39'
};
const mainLessons = Object.keys(lessonNames).filter(key => !key.startsWith('Lesson_7_'));
prefs.lessons ??= prefs.lesson === 'all' || !prefs.lesson ? [...mainLessons] : [prefs.lesson];
const rows = new Map();
function chooseLessons(keys) {
  prefs.lessons = [...new Set(keys)].sort();
  change();
}
for (const [key, name] of Object.entries(lessonNames)) {
  const row = $('lessonRows').insertRow();
  const label = element('label', '');
  const check = document.createElement('input');
  check.type = 'checkbox';
  const subgroup = key.startsWith('Lesson_7_');
  label.append(check, subgroup ? name.split(': ')[1] : name);
  if (subgroup) row.className = 'subgroup';
  row.insertCell().append(label);
  const cells = Array.from({length: 3}, () => row.insertCell());
  rows.set(key, {check, cells});
  check.onchange = () => {
    const selection = new Set(prefs.lessons);
    if (check.checked) selection.add(key);
    else selection.delete(key);
    if (key === 'Lesson_7') {
      selection.delete('Lesson_7_Key_Sentences');
      selection.delete('Lesson_7_Supplementary');
    }
    chooseLessons(selection);
  };
}
$('allLessons').onclick = () => chooseLessons(mainLessons);
$('clearLessons').onclick = () => chooseLessons([]);
function updateRows(directional, records, now) {
  for (const [key, {check, cells}] of rows) {
    const covered = key.startsWith('Lesson_7_') && prefs.lessons.includes('Lesson_7');
    check.checked = covered || prefs.lessons.includes(key);
    check.disabled = covered;
    const totals = [0, 0, 0];
    for (const card of directional) {
      if (!card.w.tags.includes(key)) continue;
      const record = records.get(card.id);
      totals[record ? (record.due <= now ? 1 : 2) : 0]++;
    }
    cells.forEach((cell, i) => { cell.textContent = totals[i]; });
  }
  const picked = mainLessons.filter(key => prefs.lessons.includes(key)).length;
  $('lessonSummary').textContent = picked === mainLessons.length ? 'all' : picked + ' of ' + mainLessons.length;
}

/* ---------- sync ----------
   Progress also lives in Supabase (tools/supabase/mandarin_schema.sql), under a random code kept in this
   browser. The same code on another device shares it. localStorage stays the working copy, so the page
   still works offline and catches up on the next sync. */
const SB = {
  url: 'https://wgysofnocxigucqocxed.supabase.co', key: 'sb_publishable_m9npQPFI2rwsFo40wY9FMg_rKHZxf80',
  hosts: ['alexwp.com', 'www.alexwp.com', 'localhost', '127.0.0.1']
};
const online = SB.hosts.includes(location.hostname);
function newCode() {
  const letters = 'abcdefghijkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), n => letters[n % 32]).join('');
}
let code = load('sync', null);
if (!code) { code = newCode(); save('sync', code); }
$('code').value = code;
$('code').onchange = () => {
  const typed = $('code').value.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40);
  if (typed.length >= 10) { code = typed; save('sync', code); sync(); }
  $('code').value = code;
};
function localRecords() {
  const out = {};
  for (const card of cards) {
    const record = load('srs.' + card.id, null);
    if (record) out[card.id] = {...record, at: record.at || 1};
  }
  return out;
}
// Sends the given records (everything, by default) and takes back whatever the server has that is newer.
async function sync(records = localRecords()) {
  if (!online) { $('syncState').textContent = ''; return; }
  const asked = code, log = load('log', []);
  try {
    const response = await fetch(SB.url + '/rest/v1/rpc/mandarin_sync', {
      method: 'POST',
      headers: {apikey: SB.key, Authorization: 'Bearer ' + SB.key, 'Content-Type': 'application/json'},
      body: JSON.stringify({p_code: asked, p_records: {...records, _log: log}})
    });
    if (!response.ok) throw new Error(response.status);
    const stored = await response.json();
    const sent = new Set(log.map(entry => entry.card + entry.at));
    save('log', load('log', []).filter(entry => !sent.has(entry.card + entry.at)));
    if (asked !== code) return;
    let changed = false;
    for (const [id, theirs] of Object.entries(stored)) {
      if (!index.has(id)) continue;
      const mine = load('srs.' + id, null);
      if (!mine || (mine.at || 1) < theirs.at) {
        for (const key of Object.keys(theirs)) if (theirs[key] == null) delete theirs[key];
        save('srs.' + id, theirs);
        changed = true;
      }
    }
    $('syncState').textContent = 'synced';
    if (changed && !revealed) render();
  } catch { $('syncState').textContent = 'offline'; }
}

/* ---------- audio ---------- */
function rankedMandarin(voices) {
  function quality(voice) {
    const label = voice.name + ' ' + voice.voiceURI;
    if (/premium|neural|natural|特级|神经/i.test(label)) return 3;
    if (/enhanced|增强|增強/i.test(label)) return 2;
    return voice.default ? 1 : 0;
  }
  return voices.filter(v => /^(cmn(?:[-_]|$)|zh(?:$|[-_](?:CN|Hans|SG|TW)(?:[-_]|$)))/i.test(v.lang)
    && !/cantonese|粤语|粵語/i.test(v.name))
    .sort((a, b) => Number(/[-_]TW/i.test(a.lang)) - Number(/[-_]TW/i.test(b.lang)) || quality(b) - quality(a));
}
function refreshVoices() {
  const menu = $('voice');
  const voices = rankedMandarin(window.speechSynthesis?.getVoices() || []);
  const preferred = load('voice', 'recording');
  menu.replaceChildren(new Option('Recorded', 'recording'), new Option(voices.length ? 'System: ' + voices[0].name : 'System voice', ''));
  for (const voice of voices) menu.add(new Option(voice.name, voice.voiceURI));
  menu.value = preferred === '' || voices.some(v => v.voiceURI === preferred) ? preferred : 'recording';
}
refreshVoices();
window.speechSynthesis?.addEventListener('voiceschanged', refreshVoices);
$('voice').onchange = () => save('voice', $('voice').value);

let currentAudio, currentSpeech;
function stopSpeech() {
  if (currentAudio) { currentAudio.pause(); currentAudio = null; }
  if (currentSpeech) { currentSpeech = null; window.speechSynthesis.cancel(); }
}
// quiet: started by the page rather than a tap, so a browser refusing to play isn't worth a message
function speak(word, button, quiet) {
  stopSpeech();
  const fail = text => { if (!quiet) button.title = text, button.classList.add('failed'); };
  button.classList.remove('failed');
  button.title = 'Listen (L)';
  if ($('voice').value === 'recording') {
    const audio = new Audio('audio/' + word.audio);
    currentAudio = audio;
    audio.onended = () => { if (currentAudio === audio) currentAudio = null; };
    audio.play().catch(() => {
      if (currentAudio === audio) { currentAudio = null; fail('Audio failed, try again'); }
    });
    return;
  }
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return fail('No speech in this browser');
  const utterance = new SpeechSynthesisUtterance(word.example[1].replace(/[\[\]]/g, ''));
  const voices = rankedMandarin(window.speechSynthesis.getVoices());
  const selected = load('voice', '');
  const mandarin = voices.find(v => v.voiceURI === selected) || voices[0];
  if (mandarin) utterance.voice = mandarin;
  utterance.lang = mandarin?.lang || 'zh-CN';
  currentSpeech = utterance;
  utterance.onend = () => { if (currentSpeech === utterance) currentSpeech = null; };
  utterance.onerror = () => {
    if (currentSpeech !== utterance) return;
    currentSpeech = null;
    fail('No Mandarin voice, try again');
  };
  window.speechSynthesis.speak(utterance);
}
function listenButton(word) {
  const button = element('button', '', 'listen');
  button.type = 'button';
  button.title = 'Listen (L)';
  button.setAttribute('aria-label', 'Listen to the Mandarin sentence');
  button.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z" fill="currentColor"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  button.onclick = event => { event.stopPropagation(); speak(word, button, false); };
  return button;
}

/* ---------- cards ---------- */
function exampleLine(text, hide, cls) {
  const line = element('span', '', cls);
  for (const part of text.split(/(\[[^\]]+\])/g)) {
    if (part.startsWith('[')) line.append(hide ? element('span', '', 'blank') : element('u', part.slice(1, -1)));
    else line.append(part);
  }
  return line;
}
function phrase(word, hide, cls) {
  const [pinyin, hanzi] = word.example;
  const block = element('div', '', cls + ' example');
  const characters = exampleLine(hanzi, hide, 'hanzi');
  characters.lang = 'zh-Hans';
  block.append(exampleLine(pinyin, hide, 'pinyin'), characters);
  return block;
}
function meaning(word, cls) {
  const block = element('div', '', cls);
  block.append(element('div', word.e, 'word'));
  if (word.example[2] !== word.e) block.append(element('div', word.example[2], 'translation'));
  return block;
}
function action(box, label, click, cls = '', detail = '') {
  const b = element('button', label, cls);
  if (detail) b.append(element('small', detail));
  b.onclick = click;
  box.append(b);
  return b;
}

let shown = null, revealed = false, timer, painted = '', keys = {};
function change() { save('settings', prefs); shown = null; revealed = false; render(); }
function testKey() {
  const suffix = mainLessons.every(key => prefs.lessons.includes(key)) ? 'all' : [...prefs.lessons].sort().join('+');
  return 'test.' + prefs.direction + '.' + suffix;
}
function newTest(pool) {
  const ids = pool.map(c => c.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  const state = {ids, pos: 0, correct: 0};
  save(testKey(), state);
  return state;
}

function render() {
  clearTimeout(timer);
  const testing = prefs.mode === 'test', now = Date.now(), today = dayStart(now);
  const records = new Map(cards.map(c => [c.id, known(load('srs.' + c.id, null))]));
  const directional = cards.filter(c => prefs.direction === 'both' || prefs.direction === c.dir);
  const pool = directional.filter(c => c.w.tags.some(t => prefs.lessons.includes(t)));
  updateRows(directional, records, now);

  // what's left today: cards still being learned first, then reviews, then a limited number of new cards
  const learning = r => r.span < day;
  const due = pool.filter(c => records.get(c.id)?.due <= now).sort((a, b) => {
    const x = records.get(a.id), y = records.get(b.id);
    return Number(learning(y)) - Number(learning(x)) || x.due - y.due;
  });
  const waiting = pool.filter(c => { const r = records.get(c.id); return r && r.due > now && learning(r); });
  let introduced = 0, done = 0;
  const seenToday = new Set();
  for (const c of cards) {
    const r = records.get(c.id);
    if (!r) continue;
    if (r.first >= today) introduced++;
    if (r.at >= today) { done++; seenToday.add(c.w.id); }
  }
  const extra = prefs.extraDay === today ? prefs.extra : 0;
  const allowance = Math.max(0, prefs.newPerDay + extra - introduced);
  const unseen = pool.filter(c => !records.get(c.id));
  // the two directions of a word are kept a day apart where possible
  let fresh = unseen.filter(c => !seenToday.has(c.w.id)).slice(0, allowance);
  if (!fresh.length && !due.length && !waiting.length) fresh = unseen.slice(0, allowance);

  $('review').setAttribute('aria-pressed', String(!testing));
  $('test').setAttribute('aria-pressed', String(testing));
  const exam = testing ? (load(testKey(), null) || newTest(pool)) : null;
  const next = testing ? index.get(exam.ids[exam.pos]) : due[0] || fresh[0];
  if (next?.id !== shown) revealed = false;
  shown = next?.id;
  const left = due.length + fresh.length + waiting.length;
  const scored = testing ? exam.pos - (exam.unlearned || 0) : 0;
  $('progress').firstElementChild.style.width = (testing ? (exam.ids.length ? 100 * exam.pos / exam.ids.length : 0) : (done + left ? 100 * done / (done + left) : 0)) + '%';
  $('counts').textContent = testing ? 'Test' : [due.length + waiting.length + ' due', fresh.length + ' new'].join(', ');
  $('count').textContent = testing ? (next ? (exam.pos + 1) + ' / ' + exam.ids.length : '') : done + ' done today';

  const state = [prefs.mode, shown, revealed].join();
  const moved = state !== painted;
  if (moved) stopSpeech();
  painted = state;
  const card = $('card'), buttons = $('actions');
  card.replaceChildren();
  buttons.replaceChildren();
  buttons.className = 'actions';
  keys = {};
  card.onclick = null;
  card.classList.remove('tappable');
  $('hint').textContent = '';

  if (!pool.length) {
    card.append(element('p', 'No lessons selected.', 'note'));
    return;
  }
  if (!next) {
    if (testing) {
      card.append(element('div', scored ? Math.round(100 * exam.correct / scored) + '%' : 'Nothing scored', 'big'),
        element('p', exam.correct + ' of ' + scored + ' right' + (exam.unlearned ? ', ' + exam.unlearned + ' skipped' : ''), 'note'));
      action(buttons, 'Test again', () => { newTest(pool); render(); }, 'primary');
      buttons.classList.add('single');
      return;
    }
    if (waiting.length) {
      const at = Math.min(...waiting.map(c => records.get(c.id).due));
      card.append(element('div', 'Next card in ' + Math.max(1, Math.ceil((at - now) / minute)) + ' min', 'big'));
      timer = setTimeout(render, Math.min(30000, Math.max(100, at - now + 100)));
    } else {
      const tomorrow = pool.filter(c => records.get(c.id)?.due <= today + day).length;
      card.append(element('div', 'Done for today', 'big'), element('p', tomorrow + ' due tomorrow', 'note'));
      timer = setTimeout(render, Math.min(2147483647, today + day - now + 1000));
    }
    buttons.classList.add('single');
    if (unseen.length) action(buttons, 'Learn ' + Math.min(10, unseen.length) + ' more', () => {
      prefs.extraDay = today;
      prefs.extra = extra + 10 + Math.max(0, introduced - prefs.newPerDay - extra);
      change();
    });
    return;
  }

  const mandarin = next.dir === 'read';
  const listen = listenButton(next.w);
  const reveal = () => { revealed = true; render(); };
  card.append(mandarin ? phrase(next.w, false, 'front') : meaning(next.w, 'front'));
  if (!mandarin && !revealed) card.append(phrase(next.w, true, 'gap'));
  if (mandarin && !revealed) card.append(listen);
  if (!revealed) {
    action(buttons, 'Show answer', reveal, 'primary');
    buttons.classList.add('single');
    card.onclick = reveal;
    card.classList.add('tappable');
    keys = {' ': reveal, Enter: reveal};
    $('hint').textContent = 'Space to show the answer';
  } else {
    card.append(element('hr', ''), mandarin ? meaning(next.w, 'back') : phrase(next.w, false, 'back'), listen,
      element('p', mainLessons.filter(key => next.w.tags.includes(key)).map(key => lessonNames[key]).join(' / '), 'origin'));
    const rate = label => {
      if (shown !== next.id || !revealed) return;
      if (testing) {
        const latest = load(testKey(), exam);
        if (latest.ids[latest.pos] === next.id) {
          latest.pos++;
          if (label === 'Got it') latest.correct++;
          if (label === 'Skip') latest.unlearned = (latest.unlearned || 0) + 1;
          save(testKey(), latest);
        }
      } else {
        const record = schedule(records.get(next.id), label, Date.now(), true);
        save('srs.' + next.id, record);
        // the history waits in localStorage until the server has it
        save('log', [...load('log', []), {card: next.id, at: record.at, grade: label, span: record.span, s: record.s, d: record.d}]);
        sync({[next.id]: record});
      }
      revealed = false;
      render();
    };
    if (testing) {
      action(buttons, 'Missed', () => rate('Missed'), 'again');
      action(buttons, 'Skip', () => rate('Skip'));
      action(buttons, 'Got it', () => rate('Got it'), 'primary');
      keys = {1: () => rate('Missed'), 2: () => rate('Skip'), 3: () => rate('Got it'), ' ': () => rate('Got it')};
      $('hint').textContent = '1, 2, 3 to answer';
    } else {
      ['Again', 'Hard', 'Good', 'Easy'].forEach((name, i) => {
        const grade = i + 1;
        action(buttons, name, () => rate(grade), grade === 3 ? 'primary' : grade === 1 ? 'again' : '',
          spanText(schedule(records.get(next.id), grade, now, false).span));
        keys[grade] = () => rate(grade);
      });
      keys[' '] = keys.Enter = () => rate(3);
      $('hint').textContent = '1 to 4 to rate, space for Good';
    }
  }
  keys.l = keys.L = () => speak(next.w, listen, false);
  if (moved && prefs.autoplay && (mandarin || revealed)) speak(next.w, listen, true);
}

$('review').onclick = () => { prefs.mode = 'review'; change(); };
$('test').onclick = () => { prefs.mode = 'test'; change(); };
$('direction').onchange = () => { prefs.direction = $('direction').value; change(); };
$('newPerDay').onchange = () => { prefs.newPerDay = Number($('newPerDay').value); change(); };
$('retention').onchange = () => { prefs.retention = Number($('retention').value); change(); };
$('autoplay').onchange = () => { prefs.autoplay = $('autoplay').checked; save('settings', prefs); };
document.addEventListener('keydown', event => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.target.closest('input, select, button, summary')) return;
  const run = keys[event.key];
  if (run) { event.preventDefault(); run(); }
});
window.addEventListener('storage', event => { if (event.key?.startsWith(prefix)) render(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); sync(); } });
render();
sync();
