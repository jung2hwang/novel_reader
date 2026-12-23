'use strict';
const $ = id => document.getElementById(id);

/* ---------- 저장소 ---------- */
const dbReady = new Promise((ok, no) => {
  const r = indexedDB.open('novel-reader', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('books', { keyPath: 'id' }); // 제목, 읽던 줄
    r.result.createObjectStore('texts');                     // 본문
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function tx(stores, mode, fn) {
  const db = await dbReady;
  return new Promise((ok, no) => {
    const t = db.transaction(stores, mode), req = fn(t);
    t.oncomplete = () => ok(req && req.result);
    t.onerror = t.onabort = () => no(t.error);
  });
}
const allBooks = () => tx(['books'], 'readonly', t => t.objectStore('books').getAll());
const getText = id => tx(['texts'], 'readonly', t => t.objectStore('texts').get(id));
const putBook = b => tx(['books'], 'readwrite', t => { t.objectStore('books').put(b); });
const addBook = (b, text) => tx(['books', 'texts'], 'readwrite', t => {
  t.objectStore('books').put(b); t.objectStore('texts').put(text, b.id);
});
const delBook = id => tx(['books', 'texts'], 'readwrite', t => {
  t.objectStore('books').delete(id); t.objectStore('texts').delete(id);
});

let toastTimer;
function toast(msg) {
  const s = document.createElement('span');
  s.textContent = msg; $('toast').replaceChildren(s);
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').replaceChildren(), 3500);
}

/* ---------- 서재 ---------- */
let sel = null; // 마우스링으로 고른 책
function markSel() {
  for (const li of $('books').children) li.classList.toggle('sel', paged() && li.dataset.id === sel);
}
function moveSel(d) {
  const items = [...$('books').children], i = items.findIndex(li => li.dataset.id === sel);
  const to = items[Math.max(0, Math.min(items.length - 1, i + d))];
  if (!to) return;
  sel = to.dataset.id; markSel();
  if (to === items[0]) scrollTo(0, 0); else to.scrollIntoView({ block: 'nearest' });
}
async function showLibrary() {
  const all = (await allBooks()).sort((a, b) => b.at - a.at || a.title.localeCompare(b.title, 'ko', { numeric: true }));
  $('empty').hidden = all.length > 0;
  $('find').hidden = all.length < 8;
  const q = $('find').hidden ? '' : $('find').value.trim().toLowerCase();
  const books = all.filter(b => b.title.toLowerCase().includes(q));
  $('books').replaceChildren(...books.map(b => {
    const li = document.createElement('li');
    li.dataset.id = b.id;
    const open = document.createElement('button'), del = document.createElement('button');
    const name = document.createElement('b'), info = document.createElement('small');
    open.className = 'open'; del.className = 'del';
    name.textContent = b.title;
    const dir = (b.key || '').split('/').slice(0, -1).join('/');
    info.textContent = (dir ? dir + ' · ' : '') + (b.pct ? b.pct + '% 읽음' : '아직 안 읽음');
    const bar = document.createElement('progress');
    bar.max = 100; bar.value = b.pct; bar.setAttribute('aria-hidden', 'true');
    open.append(name, info, bar);
    open.onclick = () => openBook(b);
    del.textContent = '삭제';
    del.setAttribute('aria-label', b.title + ' 삭제');
    del.onclick = async () => {
      if (!confirm(`‘${b.title}’을 서재에서 지울까? 폰에 있는 원본 파일은 그대로야.`)) return;
      await delBook(b.id); showLibrary();
    };
    li.append(open, del);
    return li;
  }));
  if (![...$('books').children].some(li => li.dataset.id === sel)) sel = books[0] && books[0].id;
  markSel();
}

// 같은 이름의 책이 있으면: 내용이 같으면 건너뛰고, 이어 쓴 파일이면 읽던 위치를 두고 본문만 바꾼다
async function importOne(f, known, now) {
  const path = (f.webkitRelativePath || '').split('/').slice(1).join('/') || f.name;
  const key = path.normalize('NFC');
  const same = known.filter(b => (b.key || b.title + '.txt') === key);
  if (same.some(b => b.size === f.size && b.mtime === f.lastModified)) return 'same';
  const text = Parser.decode(await f.arrayBuffer());
  if (!text.trim()) throw new Error('빈 파일');
  const stamp = { key, size: f.size, mtime: f.lastModified };
  for (const b of same) {
    const old = await getText(b.id);
    if (old === undefined) continue;
    if (old === text) { await putBook(Object.assign(b, stamp)); return 'same'; }
    if (old.slice(0, 200) === text.slice(0, 200)) {
      const pct = Math.min(99, Math.floor(b.pct * old.length / text.length));
      await addBook(Object.assign(b, stamp, { pct }), text); return 'updated';
    }
  }
  const book = { id: now + '-' + Math.random().toString(36).slice(2), title: key.split('/').pop().replace(/\.(txt|md|markdown)$/i, ''), at: now, line: 0, pct: 0, ...stamp };
  await addBook(book, text); known.push(book);
  return 'added';
}
async function importFiles(e) {
  const input = e.target;
  // 다 읽은 뒤에 비워야 같은 폴더를 다시 골라도 change가 일어난다
  try { await importAll(input); } finally { input.value = ''; }
}
async function importAll(input) {
  const files = [...input.files].filter(f => /\.(txt|md|markdown)$/i.test(f.name) && !f.name.startsWith('.'));
  if (!input.files.length) return;
  if (!files.length) return toast('txt 파일을 찾지 못했어.');
  const n = { added: 0, updated: 0, same: 0 }, failed = [], now = Date.now(), known = await allBooks();
  for (const [i, f] of files.entries()) {
    if (files.length > 5) toast(`가져오는 중 ${i + 1}/${files.length}`);
    try { n[await importOne(f, known, now)]++; }
    catch (err) { console.error(err); failed.push(f.name.normalize('NFC')); }
  }
  let msg = [n.added && `새 책 ${n.added}권`, n.updated && `바뀐 책 ${n.updated}권`, n.same && `그대로 ${n.same}권`].filter(Boolean).join(', ');
  if (failed.length) msg += (msg ? '. ' : '') + '가져오지 못한 파일: ' + failed.slice(0, 3).join(', ') + (failed.length > 3 ? ` 외 ${failed.length - 3}개` : '');
  toast(msg);
  if (n.added && navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  showLibrary();
}
$('file').onchange = $('folder').onchange = importFiles;
$('find').oninput = () => showLibrary();

/* ---------- 읽기 ---------- */
let cur = null; // {book, lines, pages, toc, page}

let opening = false;
async function openBook(book) {
  if (opening || cur) return;
  opening = true;
  try { await loadBook(book); } finally { opening = false; }
}
async function loadBook(book) {
  sel = book.id;
  const text = await getText(book.id);
  if (text === undefined) return toast('본문을 찾지 못했어. 파일을 다시 추가해줘.');
  const lines = text.split('\n');
  // at[i] = i번째 줄 앞까지의 글자 수. 퍼센트를 글자 기준으로 계산한다
  const at = new Float64Array(lines.length + 1);
  lines.forEach((l, i) => { at[i + 1] = at[i] + l.length + 1; });
  const who = Parser.speakers(lines, book.title);
  cur = { book, lines, at, ...Parser.index(lines, book.names || who.auto), page: -1, who };
  book.at = Date.now();
  $('title').textContent = book.title;
  $('library').hidden = true; $('reader').hidden = false;
  document.body.classList.toggle('reading', paged()); // 마우스링 모드에서는 메뉴가 첫 줄을 가리지 않게
  document.documentElement.classList.toggle('paged', paged());
  history.pushState({ reader: true }, '');
  goLine(book.line);
}

function showPage(n) {
  if (anim) { cancelAnimationFrame(anim.id); anim = null; }
  cur.page = n;
  const p = cur.pages[n];
  $('text').innerHTML = Parser.render(cur.lines, p.start, p.end, false, prefs.who === 'inline' ? null : cur.book.names || cur.who.auto, cur.who.tails);
  $('prev').hidden = n === 0;
  $('next').hidden = n === cur.pages.length - 1;
}
function goLine(line) {
  if (anim) { cancelAnimationFrame(anim.id); anim = null; }
  let n = cur.pages.findIndex(p => line < p.end);
  if (n < 0) n = cur.pages.length - 1;
  if (n !== cur.page) showPage(n);
  if (line <= cur.pages[n].start) scrollTo(0, 0);
  else if (paged()) {
    const el = [...$('text').children].filter(e => +e.dataset.l <= line).pop();
    const first = el && $('text').querySelector(`[data-l="${el.dataset.l}"]`);
    scrollTo(0, first ? first.getBoundingClientRect().top + scrollY - viewTop() - 4 : 0);
  }
  else {
    let hit = null;
    for (const el of $('text').children) { if (+el.dataset.l > line) break; if (!hit || el.dataset.l !== hit.dataset.l) hit = el; }
    scrollTo(0, hit ? hit.getBoundingClientRect().top + scrollY - 64 : 0);
  }
  mask(); track();
}
// 화면 맨 위에 보이는 블록의 줄 번호 (이분 탐색)
function topLine() {
  const els = $('text').children, edge = paged() ? viewTop() + 6 : 66;
  let lo = 0, hi = els.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (els[mid].getBoundingClientRect().bottom > edge) hi = mid; else lo = mid + 1;
  }
  return els[lo] ? +els[lo].dataset.l : cur.pages[cur.page].start;
}
const ratio = line => cur.at[line] / cur.at[cur.lines.length];
function lineAt(r) {
  const want = r * cur.at[cur.lines.length];
  let lo = 0, hi = cur.lines.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cur.at[m] <= want) lo = m; else hi = m - 1; }
  return lo;
}
function track() {
  if (!cur) return;
  const atEnd = cur.page === cur.pages.length - 1 && (paged() ? !cutLine() : innerHeight + scrollY >= document.documentElement.scrollHeight - 4);
  const b = cur.book;
  b.line = topLine();
  b.pct = atEnd ? 100 : Math.min(99, Math.floor(ratio(b.line) * 100));
  $('pct').textContent = $('mini').textContent = b.pct + '%';
  if (document.activeElement !== $('seek') || !seeking) $('seek').value = atEnd ? 1000 : ratio(b.line) * 1000;
  clearTimeout(saveTimer); saveTimer = setTimeout(save, 300);
}
let saveTimer, seeking = false, ticking = false;
function save() { clearTimeout(saveTimer); if (cur) return putBook(cur.book).catch(e => { console.error(e); toast('읽던 위치를 저장하지 못했어'); }); }

addEventListener('scroll', () => {
  if (!cur || ticking) return;
  ticking = true; requestAnimationFrame(() => { ticking = false; track(); });
}, { passive: true });
document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });

const nextPage = () => { if (cur.page < cur.pages.length - 1) goLine(cur.pages[cur.page + 1].start); };
const prevPage = toBottom => {
  if (!cur.page) return;
  showPage(cur.page - 1);
  scrollTo(0, toBottom ? document.documentElement.scrollHeight : 0); track();
};
$('next').onclick = nextPage;
$('prev').onclick = () => prevPage(false);

const calm = matchMedia('(prefers-reduced-motion: reduce)');
/* 마우스링 모드: 관성 스크롤을 막고, 줄이 잘리지 않게 정한 만큼만 옮긴다 */
const paged = () => prefs.flow === 'page';
const viewTop = () => $('mask-top').offsetHeight;
const viewBottom = () => innerHeight - $('mini').offsetHeight;
// 문서 좌표 from~to에 걸친 글줄들. 이름표는 다음 줄과 떨어지지 않게 묶는다
function textLines(from, to) {
  const out = []; let label = null;
  for (const el of $('text').children) {
    const r = el.getBoundingClientRect(), top = r.top + scrollY, bottom = r.bottom + scrollY;
    if (bottom < from) continue;
    if (top > to) break;
    if (el.classList.contains('who')) { if (r.height) label = top; continue; }
    let rects = [];
    if (el.tagName === 'HR') rects = [r];
    else if (el.classList.contains('table')) rects = [...el.querySelectorAll('tr')].map(x => x.getBoundingClientRect());
    else {
      // 글자만 잰다. 상자까지 재면 긴 인용문이나 목록이 한 줄로 합쳐진다
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), g = document.createRange();
      while (w.nextNode()) { g.selectNodeContents(w.currentNode); rects.push(...g.getClientRects()); }
      rects = rects.filter(x => x.height && x.width);
    }
    const lines = [];
    for (const x of rects.sort((a, b) => a.top - b.top)) {
      const last = lines[lines.length - 1], t = x.top + scrollY, b = x.bottom + scrollY;
      if (last && t < last.bottom - x.height / 2) last.bottom = Math.max(last.bottom, b);
      else lines.push({ top: t, bottom: b });
    }
    if (label !== null && lines.length) { lines[0].top = label; label = null; }
    out.push(...lines);
  }
  return out;
}
// 화면 아래에 다 들어오지 못한 첫 줄
const cutLine = () => textLines(scrollY + viewTop(), scrollY + innerHeight + 400).find(l => l.bottom > scrollY + viewBottom() + 1);
function mask() {
  if (!paged()) return;
  let c = cutLine();
  if (c && c.bottom - c.top > (viewBottom() - viewTop()) * 0.9) c = null; // 화면보다 큰 것은 가리지 않는다
  $('mask-bottom').style.height = Math.max(0, innerHeight - (c ? Math.max(c.top - scrollY - 2, viewTop()) : viewBottom())) + 'px';
}
let anim = null; // {to, id}
function settle() { if (anim) { cancelAnimationFrame(anim.id); scrollTo(0, anim.to); anim = null; } }
function moveTo(to, smooth) {
  const from = scrollY, t0 = performance.now();
  if (!smooth || calm.matches) { scrollTo(0, to); mask(); track(); return; }
  $('mask-bottom').style.height = $('mini').offsetHeight + 'px';
  const step = t => {
    const k = Math.min(1, Math.max(0, (t - t0) / 180));
    scrollTo(0, from + (to - from) * (1 - (1 - k) ** 3));
    if (k < 1) anim.id = requestAnimationFrame(step); else { anim = null; mask(); track(); }
  };
  anim = { to, id: requestAnimationFrame(step) };
}
// amount = 화면의 몇 배를 옮길지 (0.25, 0.5, 1). 글줄 시작에 맞춘다
function turn(dir, amount = 1) {
  settle();
  const vt = viewTop(), room = viewBottom() - vt - 4, here = scrollY;
  const backTo = end => {
    const l = textLines(end - room, end).find(x => x.top >= end - room - 1);
    return (l ? l.top : end - room) - vt - 4;
  };
  if (dir > 0) {
    const c = cutLine();
    if (!c) return nextPage();
    let to = c.top - vt - 4;
    if (amount < 1) {
      const want = here + room * amount;
      const l = textLines(here + vt, here + innerHeight).find(x => x.top - vt - 4 >= want - 12);
      to = l ? Math.min(to, l.top - vt - 4) : want;
    }
    if (to <= here + 8) to = here + room * Math.min(amount, 0.9); // 화면보다 긴 표나 코드
    return moveTo(to, amount < 1);
  } else {
    const above = textLines(0, here + vt).filter(l => l.top < here + vt - 1);
    if (!above.length) {
      if (!cur.page) return;
      showPage(cur.page - 1); scrollTo(0, 0);
      const all = textLines(0, 1e9);
      scrollTo(0, Math.max(0, backTo(all[all.length - 1].bottom)));
    } else {
      let to;
      if (amount < 1) {
        const want = here - room * amount;
        const l = above.find(x => x.top - vt - 4 >= want - 12 && x.top - vt - 4 < here - 8);
        to = l ? l.top - vt - 4 : want;
      } else to = Math.min(backTo(here + vt), here - room * 0.5);
      return moveTo(to < 60 ? 0 : to, amount < 1);
    }
  }
  mask(); track();
}
let lastTurn = 0;
function tooSoon() {
  const now = Date.now();
  if (now - lastTurn < prefs.wait * 1000) return true;
  lastTurn = now; return false;
}
function ringTurn(dir) {
  if (tooSoon()) return;
  document.body.classList.add('reading'); turn(dir, +prefs.amount);
}
const busy = e => !cur || document.querySelector('dialog[open]') || (e.target.closest && e.target.closest('.bar'));

/* 화면 밀기. JX-11 신호: 휠 = 세로 약 ±300px, ◁▷ 버튼 = 가로 ±312px, 옆으로 흔들림 없이 0.3초 안에 끝난다.
   책: 세로와 왼쪽은 24px에서 바로 넘기고, 오른쪽은 손을 뗄 때 링이면 서재로, 손가락이면 이전으로 간다.
   서재: 링이면 책 고르기, 손가락이면 평소처럼 스크롤한다. */
const isRing = (dx, dy, ms) => Math.min(Math.abs(dx), Math.abs(dy)) < 1.5 && Math.max(Math.abs(dx), Math.abs(dy)) >= 200 && ms < 500;
let touch = null;
addEventListener('touchstart', e => {
  const t = e.touches[0];
  const skip = e.touches.length > 1 || document.querySelector('dialog[open]') || (cur ? busy(e) : !paged());
  touch = skip ? null : { x: t.clientX, y: t.clientY, last: t.clientY, at: Date.now(), inBook: !!cur, done: false, mode: '' };
}, { passive: true });
addEventListener('touchmove', e => {
  if (!touch || !paged() || String(getSelection())) return;
  const t = e.touches[0], dx = t.clientX - touch.x, dy = t.clientY - touch.y;
  if (!touch.inBook) {
    const straight = Math.min(Math.abs(dx), Math.abs(dy)) < 1.5;
    if (!touch.mode) touch.mode = straight ? 'ring' : 'native';
    if (touch.mode === 'native') return;
    if (e.cancelable) e.preventDefault();
    if (touch.mode === 'ring' && (!straight || Date.now() - touch.at > 500)) touch.mode = 'hand'; // 손가락이었으면 따라 움직인다
    if (touch.mode === 'hand') { scrollBy(0, touch.last - t.clientY); touch.last = t.clientY; }
    return;
  }
  if (e.cancelable) e.preventDefault();
  if (touch.done || Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
  touch.done = true;
  if (Math.abs(dy) >= Math.abs(dx)) ringTurn(dy < 0 ? 1 : -1);
  else if (dx < 0) ringTurn(1);
  else touch.mode = 'right';
}, { passive: false });
addEventListener('touchend', e => {
  if (!touch) return;
  const t = e.changedTouches[0], dx = t.clientX - touch.x, dy = t.clientY - touch.y, ms = Date.now() - touch.at, was = touch;
  touch = null;
  note(`터치 이동 x${Math.round(dx)} y${Math.round(dy)} (${ms}ms)`);
  if (!paged() || was.inBook !== !!cur) return;
  const ring = isRing(dx, dy, ms);
  if (was.inBook) {
    if (was.mode !== 'right') return;
    if (!ring) return ringTurn(-1);
    if (!tooSoon()) { lastTurn += 500; history.back(); }
  } else if (ring) {
    if (Math.abs(dy) > Math.abs(dx)) { if (!tooSoon()) moveSel(dy < 0 ? 1 : -1); }
    else if (dx < 0 && !tooSoon()) {
      const li = [...$('books').children].find(x => x.dataset.id === sel);
      if (li) { lastTurn += 500; li.querySelector('.open').click(); } // 두 번 눌려도 책장이 넘어가지 않게
    }
  }
}, { passive: true });
addEventListener('touchcancel', () => { touch = null; }, { passive: true });
// 휠: 관성으로 이어지는 신호는 한 번으로 본다. 0.18초 쉬거나 방향이 바뀌면 새 동작
let wheelAt = 0, wheelDir = 0;
addEventListener('wheel', e => {
  if (busy(e)) return;
  note(`휠 x${Math.round(e.deltaX)} y${Math.round(e.deltaY)}`);
  if (!paged()) return;
  if (e.cancelable) e.preventDefault();
  const d = Math.sign(Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX), now = Date.now();
  if (!d) return;
  const fresh = now - wheelAt > 180 || d !== wheelDir;
  wheelAt = now; wheelDir = d;
  if (fresh) ringTurn(d);
}, { passive: false });
const KEYS = { ArrowDown: 1, ArrowRight: 1, PageDown: 1, ' ': 1, Enter: 1, ArrowUp: -1, ArrowLeft: -1, PageUp: -1 };
addEventListener('keydown', e => {
  if (busy(e)) return;
  note('키 ' + (e.key === ' ' ? 'Space' : e.key));
  if (!paged() || !Object.hasOwn(KEYS, e.key)) return;
  e.preventDefault();
  if (!e.repeat) ringTurn(KEYS[e.key]);
});
// 링 신호 확인: 최근 신호를 화면에 보여준다 (저장하지 않음)
let notes = [], noteAt = 0;
function note(s) {
  if ($('diag').hidden) return;
  const now = Date.now();
  notes.push(`+${noteAt ? now - noteAt : 0}ms  ${s}`); noteAt = now;
  notes = notes.slice(-10); $('diag').textContent = notes.join('\n');
}
$('diag-on').onchange = () => {
  $('diag').hidden = !$('diag-on').checked; notes = []; noteAt = 0;
  $('diag').textContent = '설정을 닫고 링을 한 번 굴려봐';
};
addEventListener('resize', () => { if (cur && paged()) goLine(cur.book.line); });

// 왼쪽/오른쪽 탭 = 한 화면 넘기기, 가운데 탭 = 메뉴
let glide = { to: 0, until: 0 }; // 빠르게 연달아 탭해도 한 화면씩 정확히 넘어가게
function slide(d) {
  const now = Date.now(), max = document.documentElement.scrollHeight - innerHeight;
  const to = Math.max(0, Math.min(max, (now < glide.until ? glide.to : scrollY) + d));
  glide = { to, until: now + 400 };
  scrollTo({ top: to, behavior: calm.matches ? 'auto' : 'smooth' });
}
$('reader').addEventListener('click', e => {
  if (e.target.closest('a,button,.bar') || String(getSelection())) return;
  const x = e.clientX / innerWidth, step = innerHeight * 0.85;
  if (x > 0.25 && x < 0.75) return void document.body.classList.toggle('reading');
  document.body.classList.add('reading');
  if (paged()) return turn(x >= 0.75 ? 1 : -1);
  if (x >= 0.75) {
    if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) nextPage(); else slide(step);
  } else if (scrollY <= 0) prevPage(true); else slide(-step);
});

$('seek').oninput = () => { seeking = true; $('pct').textContent = Math.round($('seek').value / 10) + '%'; };
$('seek').onchange = () => { seeking = false; goLine(lineAt($('seek').value / 1000)); };

$('back').onclick = () => history.back();
addEventListener('popstate', async () => {
  if (!cur) return;
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
  settle(); await save(); cur = null;
  $('reader').hidden = true; $('library').hidden = false; $('text').replaceChildren();
  document.body.classList.remove('reading'); document.documentElement.classList.remove('paged');
  $('diag').hidden = true; $('diag-on').checked = false;
  scrollTo(0, 0); showLibrary();
});

/* ---------- 목차, 설정 ---------- */
$('toc-btn').onclick = () => {
  const items = cur.toc.length ? cur.toc : cur.pages.map((p, i) => ({ line: p.start, level: 1, title: (i + 1) + '페이지' }));
  let now = -1;
  items.forEach((t, i) => { if (t.line <= cur.book.line) now = i; });
  $('toc-list').replaceChildren(...items.map((t, i) => {
    const li = document.createElement('li'), b = document.createElement('button');
    b.textContent = t.title; b.style.paddingLeft = (Math.min(t.level, 4) - 1) * 14 + 'px';
    if (i === now) b.className = 'now';
    b.onclick = () => { $('toc').close(); goLine(t.line); };
    li.append(b); return li;
  }));
  $('toc').showModal();
  $('toc-list').querySelector('.now')?.scrollIntoView({ block: 'center' });
};
$('set-btn').onclick = () => { showNames(); $('settings').showModal(); };
function redraw() { const line = cur.book.line; showPage(cur.page); goLine(line); }
function showNames() {
  const names = { ...(cur.book.names || cur.who.auto) };
  const NEXT = { char: 'me', me: undefined, undefined: 'char' }, LABEL = { char: '캐릭터', me: '유저' };
  $('names-box').hidden = prefs.who === 'inline' || !cur.who.list.length;
  $('names').replaceChildren(...cur.who.list.map(([name, count]) => {
    const b = document.createElement('button');
    const role = Object.hasOwn(names, name) ? names[name] : undefined;
    b.textContent = role ? `${name} · ${LABEL[role]}` : `${name} (${count}번)`;
    b.classList.toggle('now', !!role);
    b.onclick = () => {
      const next = NEXT[role];
      if (next) names[name] = next; else delete names[name];
      cur.book.names = names; showNames(); redraw(); save();
    };
    return b;
  }));
}
document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => {
  if (e.target === d || e.target.closest('[data-close]')) d.close();
}));

const LIMIT = { size: [14, 32], lead: [1.3, 2.6], pad: [2, 50], wait: [0.1, 2] };
let prefs = { size: 17, lead: 2.1, pad: 10, bold: true, act: 'italic', who: 'top', flow: 'scroll', amount: '0.25', wait: 0.3, colors: {}, theme: 'dark' };
try { prefs = { ...prefs, ...JSON.parse(localStorage.prefs || '{}') }; } catch {}
const darkMq = matchMedia('(prefers-color-scheme: dark)');
function applyPrefs() {
  const line = cur && cur.book.line, r = document.documentElement;
  applyColors();
  r.style.setProperty('--size', prefs.size + 'px');
  r.classList.toggle('paged', !!cur && paged());
  document.querySelectorAll('.ring-btn').forEach(b => b.setAttribute('aria-pressed', paged()));
  markSel();
  $('o-wait').textContent = prefs.wait.toFixed(1); $('ring-box').hidden = !paged();
  r.dataset.act = prefs.act; r.dataset.who = prefs.who;
  r.style.setProperty('--weight', prefs.bold ? 600 : 400); $('bold').checked = prefs.bold;
  r.style.setProperty('--lead', prefs.lead);
  r.style.setProperty('--pad', prefs.pad + 'px');
  $('o-size').textContent = prefs.size; $('o-lead').textContent = prefs.lead.toFixed(1); $('o-pad').textContent = prefs.pad;
  document.querySelectorAll('[data-set]').forEach(b => {
    const [k, v] = b.dataset.set.split(','), on = prefs[k] === v && !(k === 'theme' && prefs.colors.bg);
    b.classList.toggle('now', on); b.setAttribute('aria-pressed', on);
  });
  if (cur) { cur.book.line = line; showNames(); redraw(); }
}
/* 색: prefs.colors에 직접 고른 것만 담고, 없으면 배경 테마의 기본색을 쓴다 */
const PALETTE = `000000 484848 5A5A5A 787878 A0A0A0 C2C2C2 EEEEEE FFFFFF
E6BFC0 FFCABF FFEEC5 E2F0D5 B8E6E0 B9E9FF CFD3F0 E1BFE7
C76C6C FF8C69 FFCE4A B0D788 83CCC5 58CCFF 9FA9D8 BA6AC8
AF3032 FF5430 FFA028 80B54A 2EA698 1AA9F4 5C6BC0 9C2EB0
992325 DB4A27 FF7022 568D35 13897A 1187D2 3A4BAB 6A2297
7B1D1E AD381D CB591B 456F2A 0F6D60 0D6CA6 2E3B85 541B79
611718 802B16 984312 385822 0B4D44 0A527E 232D65 3F145A`.split(/\s+/).map(c => '#' + c);
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const lum = h => { const [r, g, b] = rgb(h).map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const mix = (h, to, k) => 'rgb(' + rgb(h).map(v => Math.round(v + (to - v) * k)).join(',') + ')';
let slot = 'ct';
function applyColors() {
  const r = document.documentElement, c = prefs.colors, set = (k, v) => v ? r.style.setProperty(k, v) : r.style.removeProperty(k);
  // 배경을 직접 고르면 밝기에 맞춰 버튼과 기본 글자색을 고르고, 말풍선과 선은 배경에서 만든다
  const dark = c.bg && contrast(c.bg, '#FFFFFF') >= contrast(c.bg, '#000000');
  r.dataset.theme = c.bg ? (dark ? 'dark' : 'light') : prefs.theme === 'auto' ? (darkMq.matches ? 'dark' : 'light') : prefs.theme;
  set('--bg', c.bg);
  set('--soft', c.bg && mix(c.bg, dark ? 255 : 0, dark ? 0.11 : 0.06));
  set('--line', c.bg && mix(c.bg, dark ? 255 : 0, 0.2));
  set('--dim', c.bg && mix(c.bg, dark ? 255 : 0, 0.62));
  for (const k of ['ct', 'ca', 'mt', 'ma']) set('--' + k, c[k]);
  document.querySelector('meta[name=theme-color]').content = colorOf('bg');
}
// 지금 실제로 보이는 색 (#RRGGBB)
function colorOf(k) {
  if (prefs.colors[k]) return prefs.colors[k];
  const v = getComputedStyle(document.documentElement).getPropertyValue({ bg: '--bg', ct: '--fg', mt: '--fg', ca: '--dim', ma: '--dim' }[k]).trim();
  const m = v.match(/^rgb\((\d+), ?(\d+), ?(\d+)\)$/);
  const h = m ? '#' + m.slice(1).map(x => (+x).toString(16).padStart(2, '0')).join('') : v;
  return (h.length === 4 ? '#' + [...h.slice(1)].map(x => x + x).join('') : h).toUpperCase();
}
function showColors(keepHex) {
  const now = colorOf(slot);
  document.querySelectorAll('[data-slot]').forEach(b => {
    b.classList.toggle('now', b.dataset.slot === slot); b.setAttribute('aria-pressed', b.dataset.slot === slot);
    b.lastElementChild.style.background = colorOf(b.dataset.slot);
  });
  for (const b of $('palette').children) b.classList.toggle('now', b.dataset.c === now);
  $('pick').value = now.toLowerCase();
  if (!keepHex) $('hex').value = now;
  const names = { ct: '캐릭터 대사', ca: '캐릭터 지문', mt: '유저 대사', ma: '유저 지문' };
  const weak = Object.keys(names).filter(k => contrast(colorOf(k), colorOf('bg')) < 3).map(k => names[k]);
  $('contrast').textContent = weak.length ? '배경과 색이 비슷해서 잘 안 보일 수 있어: ' + weak.join(', ') : '';
}
function setColor(v, keepHex) {
  prefs.colors = { ...prefs.colors };
  if (v) prefs.colors[slot] = v.toUpperCase(); else delete prefs.colors[slot];
  // '본문처럼'은 지문 색을 쓰지 않으므로, 지문 색을 고르면 '색만'으로 바꾼다
  const plain = v && (slot === 'ca' || slot === 'ma') && prefs.act === 'plain';
  if (plain || slot === 'bg') setPref('act', plain ? 'dim' : prefs.act);
  else { localStorage.prefs = JSON.stringify(prefs); applyColors(); }
  showColors(keepHex);
}
$('palette').replaceChildren(...PALETTE.map(c => {
  const b = document.createElement('button');
  b.dataset.c = c; b.style.background = c; b.setAttribute('aria-label', c);
  b.onclick = () => setColor(c);
  return b;
}));
document.querySelectorAll('[data-slot]').forEach(b => b.onclick = () => { slot = b.dataset.slot; showColors(); });
$('color-btn').onclick = () => { showColors(); $('colors').showModal(); };
$('pick').oninput = () => setColor($('pick').value);
$('hex').oninput = () => { const m = /^#?([0-9a-f]{6})$/i.exec($('hex').value.trim()); if (m) setColor('#' + m[1], true); };
$('hex').onblur = () => showColors();
$('slot-reset').onclick = () => setColor(null);
$('color-reset').onclick = () => { setPref('colors', {}); showColors(); };

function setPref(k, v) { prefs[k] = v; if (k === 'theme') { prefs.colors = { ...prefs.colors }; delete prefs.colors.bg; } localStorage.prefs = JSON.stringify(prefs); applyPrefs(); }
document.querySelectorAll('[data-step]').forEach(b => b.onclick = () => {
  const [k, d] = b.dataset.step.split(',');
  setPref(k, Math.min(LIMIT[k][1], Math.max(LIMIT[k][0], Math.round((prefs[k] + +d) * 10) / 10)));
});
document.querySelectorAll('[data-set]').forEach(b => b.onclick = () => setPref(...b.dataset.set.split(',')));
$('bold').onchange = () => setPref('bold', $('bold').checked);
darkMq.addEventListener('change', applyPrefs);
document.querySelectorAll('.ring-btn').forEach(b => b.onclick = () => {
  setPref('flow', paged() ? 'scroll' : 'page');
  toast(paged() ? '마우스링 켬' : '마우스링 끔');
});

/* ---------- 시작 ---------- */
history.scrollRestoration = 'manual';
$('install').hidden = navigator.standalone !== false; // iOS Safari 탭에서만 false
applyPrefs();
showLibrary().catch(e => { console.error(e); toast('저장소를 열지 못했어. 개인정보 보호 탭인지 확인해줘.'); });
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then(() => { $('offline').textContent = '오프라인 준비 완료. 이제 인터넷 없이 열려.'; })
    .catch(e => { console.error(e); $('offline').textContent = '오프라인 저장에 실패했어. 인터넷에 연결하고 다시 열어줘.'; });
} else $('offline').textContent = '이 주소에서는 오프라인 저장을 쓸 수 없어. https 주소로 열어줘.';
