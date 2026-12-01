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
const cards = words.flatMap(w => ['read','speak'].map(dir => ({w,dir,id:w.id + '.' + dir})));
const index = new Map(cards.map(c => [c.id,c]));
const prefs = load('settings',{mode:'review',direction:'both',lesson:'all'});
$('direction').value = prefs.direction;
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
  const cells = Array.from({length:3}, () => row.insertCell());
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
    const totals = [0,0,0];
    for (const card of directional) {
      if (!card.w.tags.includes(key)) continue;
      const record = records.get(card.id);
      totals[record ? (record.due <= now ? 1 : 2) : 0]++;
    }
    cells.forEach((cell,i) => {cell.textContent = totals[i];});
  }
}
const day = 86400000;
let shown = null, revealed = false, timer;

// Progress also lives in Supabase (tools/supabase/mandarin_schema.sql), under a random code kept in this
// browser. The same code on another device shares it. localStorage stays the working copy, so the page
// still works offline and catches up on the next sync.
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
    if (record) out[card.id] = {span: record.span, due: record.due, at: record.at || 1};
  }
  return out;
}
// Sends the given records (everything, by default) and takes back whatever the server has that is newer.
async function sync(records = localRecords()) {
  if (!online) { $('syncState').textContent = ''; return; }
  const asked = code;
  try {
    const response = await fetch(SB.url + '/rest/v1/rpc/mandarin_sync', {
      method: 'POST',
      headers: {apikey: SB.key, Authorization: 'Bearer ' + SB.key, 'Content-Type': 'application/json'},
      body: JSON.stringify({p_code: asked, p_records: records})
    });
    if (!response.ok) throw new Error(response.status);
    const stored = await response.json();
    if (asked !== code) return;
    let changed = false;
    for (const [id, theirs] of Object.entries(stored)) {
      if (!index.has(id)) continue;
      const mine = load('srs.' + id, null);
      if (!mine || (mine.at || 1) < theirs.at) { save('srs.' + id, theirs); changed = true; }
    }
    $('syncState').textContent = 'synced';
    if (changed && !revealed) render();
  } catch { $('syncState').textContent = 'offline'; }
}
function testKey() {
  const suffix = mainLessons.every(key => prefs.lessons.includes(key)) ? 'all' : [...prefs.lessons].sort().join('+');
  return 'test.' + prefs.direction + '.' + suffix;
}
function newTest(pool) {
  const ids = pool.map(c=>c.id);
  for (let i=ids.length-1;i>0;i--) {
    const j=Math.floor(Math.random()*(i+1));
    [ids[i],ids[j]]=[ids[j],ids[i]];
  }
  const state={ids,pos:0,correct:0};
  save(testKey(),state);
  return state;
}
function interval(previous,grade) {
  if (grade==='Again') return 60000;
  const oldDays=(previous?.span || 0)/day;
  const start={Hard:1,Good:2,Easy:4}[grade];
  const factor={Hard:1.3,Good:2.2,Easy:3}[grade];
  return Math.min(3650,Math.max(start,Math.ceil(oldDays*factor)))*day;
}
function delayText(ms) { return ms<day ? '1 min' : (ms/day)+'d'; }
function element(name,text,cls) {
  const node=document.createElement(name);
  if (cls) node.className=cls;
  node.textContent=text;
  return node;
}
function exampleLine(text, hide, cls) {
  const line = element('span', '', cls);
  for (const part of text.split(/(\[[^\]]+\])/g)) {
    if (part.startsWith('[')) {
      line.append(hide ? '____' : element('u', part.slice(1, -1)));
    } else line.append(part);
  }
  return line;
}
function phrase(word, hide, cls) {
  const [pinyin, hanzi] = word.example;
  const block = element('div', '', cls + ' example');
  const characters = exampleLine(hanzi, hide, 'hanzi');
  characters.lang = 'zh-Hans';
  block.append(exampleLine(pinyin, hide, 'pinyin'), ' ', characters);
  return block;
}
function meaning(word, cls) {
  const block = element('div', word.e, cls);
  if (word.example[2] !== word.e) block.append(element('div', word.example[2], 'translation'));
  return block;
}
function action(box,label,click,cls='',detail='') {
  const b=element('button',label,cls);
  if (detail) b.append(element('small',detail));
  b.onclick=click;box.append(b);
}
function change() {save('settings',prefs);shown=null;revealed=false;render();}
function rankedMandarin(voices) {
  function quality(voice) {
    const label = voice.name + ' ' + voice.voiceURI;
    if (/premium|neural|natural|特级|神经/i.test(label)) return 3;
    if (/enhanced|增强|增強/i.test(label)) return 2;
    return voice.default ? 1 : 0;
  }
  return voices.filter(v => /^(cmn(?:[-_]|$)|zh(?:$|[-_](?:CN|Hans|SG|TW)(?:[-_]|$)))/i.test(v.lang)
    && !/cantonese|粤语|粵語/i.test(v.name))
    .sort((a,b) => Number(/[-_]TW/i.test(a.lang))-Number(/[-_]TW/i.test(b.lang)) || quality(b)-quality(a));
}
function refreshVoices() {
  const menu = $('voice');
  const voices = rankedMandarin(window.speechSynthesis?.getVoices() || []);
  const preferred = load('voice', 'recording');
  menu.replaceChildren(new Option('Recorded', 'recording'), new Option(voices.length ? 'System: '+voices[0].name : 'System voice', ''));
  for (const voice of voices) menu.add(new Option(voice.name, voice.voiceURI));
  menu.value = preferred === '' || voices.some(v => v.voiceURI === preferred) ? preferred : 'recording';
}
refreshVoices();
window.speechSynthesis?.addEventListener('voiceschanged',refreshVoices);
$('voice').onchange = () => save('voice',$('voice').value);

let currentAudio;
let currentSpeech;
function stopSpeech() {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
  if (currentSpeech) {
    currentSpeech = null;
    window.speechSynthesis.cancel();
  }
}
function listenButton(word) {
  const button = element('button', 'Listen', 'listen');
  button.type = 'button';
  button.setAttribute('aria-label', 'Listen to the Mandarin sentence');
  button.onclick = () => {
    stopSpeech();
    if ($('voice').value === 'recording') {
      const audio = new Audio('audio/' + word.audio);
      currentAudio = audio;
      audio.onended = () => { if (currentAudio === audio) currentAudio = null; };
      audio.play().catch(() => {
        if (currentAudio === audio) {
          currentAudio = null;
          button.textContent = 'Audio failed, try again';
        }
      });
      return;
    }
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      button.textContent = 'No speech in this browser';
      return;
    }
    const text = word.example[1].replace(/[\[\]]/g, '');
    const utterance = new SpeechSynthesisUtterance(text);
    const voices = rankedMandarin(window.speechSynthesis.getVoices());
    const selected = load('voice', '');
    const mandarin = voices.find(v => v.voiceURI === selected) || voices[0];
    if (mandarin) utterance.voice = mandarin;
    utterance.lang = mandarin?.lang || 'zh-CN';
    utterance.rate = 1;
    currentSpeech = utterance;
    utterance.onend = () => {
      if (currentSpeech === utterance) currentSpeech = null;
    };
    utterance.onerror = () => {
      if (currentSpeech !== utterance) return;
      currentSpeech = null;
      button.textContent = 'No Mandarin voice, try again';
    };
    window.speechSynthesis.speak(utterance);
  };
  return button;
}

function render() {
  stopSpeech();
  clearTimeout(timer);
  const testing=prefs.mode==='test', now=Date.now();
  const directional=cards.filter(c=>prefs.direction==='both' || prefs.direction===c.dir);
  const pool=directional.filter(c=>c.w.tags.some(t=>prefs.lessons.includes(t)));
  const records=new Map(directional.map(c=>[c.id,load('srs.'+c.id,null)]));
  updateRows(directional,records,now);
  const fresh=pool.filter(c=>!records.get(c.id));
  const due=pool.filter(c=>records.get(c.id)?.due<=now).sort((a,b)=>records.get(a.id).due-records.get(b.id).due);
  const later=pool.length-fresh.length-due.length;
  $('counts').textContent=fresh.length+' new, '+due.length+' due, '+later+' later';
  $('review').setAttribute('aria-pressed',String(!testing));$('test').setAttribute('aria-pressed',String(testing));
  const exam=testing?(load(testKey(),null)||newTest(pool)):null;
  const next=testing?index.get(exam.ids[exam.pos]):due[0]||fresh[0];
  if (next?.id!==shown) revealed=false;
  shown=next?.id;
  const count=testing?exam.pos:later;
  const scored=testing ? exam.pos-(exam.unlearned || 0) : 0;
  $('progress').firstElementChild.style.width=(pool.length?100*count/(testing ? exam.ids.length : pool.length):0)+'%';
  $('count').textContent=testing?(next?(exam.pos+1)+' / '+exam.ids.length:'Done'):(fresh.length+due.length)+' left';
  const card=$('card');card.replaceChildren();
  const buttons=element('div','','actions');
  if (!pool.length) {
    $('count').textContent='';
    card.append(element('p','No lessons selected.','answer'));
    return;
  }
  if (!next) {
    card.append(element('div',testing?(scored ? Math.round(100*exam.correct/scored)+'%' : 'Nothing scored'):'Nothing due','question'));
    if (testing) {
      card.append(element('p',exam.correct+' of '+scored+' right'+(exam.unlearned ? ', '+exam.unlearned+' skipped' : ''),'answer'));
      action(buttons,'Test again',()=>{newTest(pool);render();},'primary');
    } else if (pool.length) {
      const dueAt=Math.min(...pool.map(c=>records.get(c.id).due));
      card.append(element('p','Next card '+new Date(dueAt).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}),'answer'));
      timer=setTimeout(render,Math.min(2147483647,Math.max(100,dueAt-now+100)));
    }
    card.append(buttons);return;
  }
  const mandarin=next.dir==='read';
  card.append(mandarin ? phrase(next.w,false,'question') : meaning(next.w,'question'));
  if (!mandarin && !revealed) card.append(phrase(next.w,true,'gap'));
  if (!revealed) action(buttons,'Show answer',()=>{revealed=true;render();},'primary');
  else {
    card.append(mandarin ? meaning(next.w,'answer') : phrase(next.w,false,'answer'));
    card.append(element('p', mainLessons.filter(key=>next.w.tags.includes(key)).map(key=>lessonNames[key]).join(' / '), 'card-origin'));
    function rate(label) {
      if (shown!==next.id || !revealed) return;
      if (testing) {
        const latest=load(testKey(),exam);
        if (latest.ids[latest.pos]===next.id) {latest.pos++;if(label==='Got it')latest.correct++;if(label==='Not learned yet')latest.unlearned=(latest.unlearned || 0)+1;save(testKey(),latest);}
      } else {
        const span=interval(records.get(next.id),label);
        const record={span,due:Date.now()+span,at:Date.now()};
        save('srs.'+next.id,record);
        sync({[next.id]:record});
      }
      revealed=false;render();
    }
    if (testing) {
      action(buttons,'Missed',()=>rate('Missed it'),'again');
      action(buttons,'Skip',()=>rate('Not learned yet'));
      action(buttons,'Got it',()=>rate('Got it'),'primary');
    } else for (const grade of ['Again','Hard','Good','Easy']) {
      action(buttons,grade,()=>rate(grade),grade==='Good'?'primary':grade==='Again'?'again':'',delayText(interval(records.get(next.id),grade)));
    }
  }
  if (mandarin || revealed) card.append(listenButton(next.w));
  card.append(buttons);
}
$('review').onclick=()=>{prefs.mode='review';change();};
$('test').onclick=()=>{prefs.mode='test';change();};
$('direction').onchange=()=>{prefs.direction=$('direction').value;change();};
window.addEventListener('storage',event=>{if(event.key?.startsWith(prefix))render();});
document.addEventListener('visibilitychange',()=>{if(!document.hidden){render();sync();}});
render();
sync();
