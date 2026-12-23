'use strict';
const Parser = (() => {
  const PAGE_MIN = 3000, PAGE_SOFT = 40000, PAGE_HARD = 60000;

  function decode(buf) {
    const b = new Uint8Array(buf);
    const dec = (enc, fatal) => new TextDecoder(enc, { fatal: !!fatal }).decode(b);
    let t;
    if (b[0] === 0xff && b[1] === 0xfe) t = dec('utf-16le');
    else if (b[0] === 0xfe && b[1] === 0xff) t = dec('utf-16be');
    else {
      try { t = dec('utf-8', true); }
      catch {
        // 일부만 깨진 파일도 있으므로 덜 깨지는 쪽을 고른다
        const u = dec('utf-8'), k = dec('euc-kr');
        const bad = s => s.split('\ufffd').length;
        t = bad(u) <= bad(k) ? u : k;
      }
    }
    return t.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').replace(/[\0\ue000\ue001]/g, '');
  }

  // 코드 상자(```). 채팅 기록은 "이름: 글 ```"처럼 줄 끝에서도 열리므로, ```가 홀수 번 나온 줄을 열고 닫는 줄로 본다
  const ticks = l => l.split('```').length - 1;
  const isFence = l => ticks(l) % 2 === 1;
  // 닫는 줄 번호. 다음 사람 말로는 넘어가지 않는다
  function closeFence(lines, i, end, stop) {
    for (let j = i + 1; j < end && j < i + 2000; j++) {
      if (stop && stop(lines[j])) return -1;
      if (isFence(lines[j])) return j;
    }
    return -1;
  }

  const CHAPTER = /^(제\s*)?\d+\s*(화|장|회|권|부|편|막)(?=$|[\s.:\-–—,(\[])/;
  const SPECIAL = /^(프롤로그|에필로그|외전|서장|종장|prologue|epilogue|chapter\s+\w+)(?=$|[\s.:\-–—,(\[\d])/i;
  function headingOf(line) {
    const s = line.trim();
    const m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(s);
    if (m) return { level: m[1].length, text: m[2] };
    if (s.length <= 40) {
      const bare = s.replace(/^[<\[【〈《*=\-\s]+|[>\]】〉》*=\-\s]+$/g, '');
      if ((CHAPTER.test(bare) || SPECIAL.test(bare)) && !/[다요죠]\.$|["”」]$/.test(bare)) return { level: 2, text: bare };
    }
    return null;
  }

  // pages: [{start,end}], toc: [{line,level,title}] — 모두 줄 번호 기준
  function index(lines, names) {
    const stop = l => !!roleOf(l, names);
    const pages = [], toc = [];
    let start = 0, size = 0;
    const cut = i => { if (i > start) { pages.push({ start, end: i }); start = i; size = 0; } };
    for (let i = 0; i < lines.length; i++) {
      const h = headingOf(lines[i]);
      if (h) {
        if (size > PAGE_MIN) cut(i);
        toc.push({ line: i, level: h.level, title: h.text.replace(/[*_`~]/g, '') });
      } else if ((size > PAGE_SOFT && !lines[i].trim()) || size > PAGE_HARD) cut(i);
      if (isFence(lines[i])) {
        const c = closeFence(lines, i, lines.length, stop);
        if (c > 0) { while (i < c) size += lines[i++].length + 1; }
      }
      size += lines[i].length + 1;
    }
    cut(lines.length);
    return { pages, toc };
  }

  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function inline(src) {
    const kept = [];
    const keep = h => '\ue000' + (kept.push(h) - 1) + '\ue001';
    let s = src
      .replace(/(`+)(.+?)\1(?!`)/g, (_, t, c) => keep('<code>' + esc(c.trim()) + '</code>'))
      .replace(/\\([\\`*_{}\[\]()#+\-.!~|<>])/g, (_, c) => keep(esc(c)))
      .replace(/<(\/?)(br|b|strong|i|em|u|s|del|sub|sup|mark|small)\s*\/?>/gi, (_, c, t) => keep('<' + c + t.toLowerCase() + '>'));
    s = esc(s)
      .replace(/!\[([^\]]*)\]\([^)\s]*\)/g, (_, a) => a ? '[그림: ' + a + ']' : '')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, t, u) =>
        keep('<a href="' + u + '" target="_blank" rel="noopener">') + t + keep('</a>'))
      .replace(/\*\*\*([^\s*](?:.*?[^\s*])?)\*\*\*/g, '<b><i>$1</i></b>')
      .replace(/\*\*([^\s*](?:.*?\S)?)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^\w*])\*([^\s*](?:[^*]*[^\s*])?)\*(?!\*)/g, '$1<i>$2</i>')
      .replace(/(^|[^\w가-힣])__([^\s_](?:.*?[^\s_])?)__(?!\w)/g, '$1<b>$2</b>')
      .replace(/(^|[^\w가-힣])_([^\s_](?:[^_]*[^\s_])?)_(?!\w)/g, '$1<i>$2</i>')
      .replace(/(^|[^\w가-힣~])~~([^\s~](?:.*?[^\s~])?)~~(?!~)/g, '$1<s>$2</s>');
    while (/\ue000\d+\ue001/.test(s)) s = s.replace(/\ue000(\d+)\ue001/g, (_, n) => kept[n]);
    return s;
  }

  const HR = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|<hr\s*\/?>)\s*$/i;
  const LIST = /^(\s*)([-*+•]|\d{1,4}[.)])\s+(.*)$/;
  const TSEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));

  // "이름: 대사" 줄. 09:32 같은 시각이나 http:// 는 제외
  const WHO = /^\s*([^\s:：*#>|<\[\]()"“”'‘’`~\-•ㄴ└\d][^:：*#>|<"“”`~.,!?]{0,19}?)\s*[:：](?!\/\/|\d)\s*(.*)$/;
  const roleOf = (l, names) => { const m = names && WHO.exec(l); return m && Object.hasOwn(names, m[1]) ? names[m[1]] : null; };
  const NOT_NAME = new Set(('작성자 시간 현재시간 장소 날짜 일시 제목 내용 이름 나이 성별 직업 상태 위치 날씨 관계 호감도 속마음 생각 감정 기분 ' +
    '복장 의상 상황 현재 목표 메모 요약 댓글 조회수 추천 비고 발신 수신 발신자 수신자 등급 특징 외모 성격 참고 주의').split(' '));

  // 먼저 나온 이름 = 캐릭터, 두 번째로 나온 이름 = 유저. auto = {이름: 'char'|'me'}, list = 설정에서 고를 후보
  function speakers(lines, title) {
    const count = new Map(), field = new Set(), rest = new Map();
    let first = null, seen = false;
    for (const l of lines) {
      const m = WHO.exec(l);
      if (m) {
        count.set(m[1], (count.get(m[1]) || 0) + 1);
        // "📅 날짜 : ..." 같은 상태창 항목은 말하는 사람이 아니다
        if (!/^[\p{L}\p{N}]/u.test(m[1]) || /^\s*[^:：]*\s[:：]/.test(l)) field.add(m[1]);
        const t = /^([^:：*`"“”]{1,40})[:：](?:\s|$)/.exec(m[2]);
        if (t) { const k = m[1] + '\n' + t[1]; rest.set(k, (rest.get(k) || 0) + 1); }
      }
      if (!seen && l.trim()) { seen = true; first = m && m[1]; }
    }
    const list = [...count].filter(c => c[1] >= 2).sort((a, b) => b[1] - a[1]);
    // Map은 처음 나온 순서를 유지하므로 ok도 등장 순서다
    const ok = [...count].filter(c => c[1] >= 3 && !NOT_NAME.has(c[0]) && !field.has(c[0]));
    const a = ok.find(c => c[0] === first) || ok.find(c => title.includes(c[0])) || ok.find(c => c[1] >= 10);
    if (!a) return { auto: {}, tails: {}, list: list.slice(0, 8) };
    // 둘이 번갈아 말하므로, 가끔 나오는 조연은 횟수로 걸러낸다
    const b = ok.find(c => c !== a && c[1] >= a[1] / 2);
    const auto = { [a[0]]: 'char' };
    if (b) auto[b[0]] = 'me';
    // 이름 안에 쌍점이 있는 경우("1팀: 부제: 대사"): 거의 매번 같은 말이 따라오면 이름의 일부로 본다
    const tails = {};
    for (const [k, n] of rest) { const [name, t] = k.split('\n'); if (Object.hasOwn(auto, name) && n >= 3 && n >= count.get(name) * 0.8) tails[name] = t; }
    return { auto, tails, list: [a, ...(b ? [b] : []), ...list.filter(c => c[0] !== a[0] && !(b && c[0] === b[0]))].slice(0, 8) };
  }

  // 여러 줄에 걸친 *지문*은 줄마다 별표를 채워 준다 (빈 줄은 넘지 않음)
  const stars = s => (s.replace(/\\\*/g, '').replace(/\*\*/g, '').match(/\*/g) || []).length;
  function spanFix(lines, i, end, fix) {
    if (stars(lines[i]) % 2 === 0 || !/(^|[^\w*])\*[^\s*][^*]*$/.test(lines[i].trim())) return;
    for (let j = i + 1; j < end && j <= i + 40 && lines[j].trim(); j++) {
      if (stars(lines[j]) % 2 === 0) continue;
      if (!/^[^*]*[^\s*]\*(?!\*)/.test(lines[j].trim())) return;
      fix[i] = lines[i].trim() + '*';
      for (let k = i + 1; k < j; k++) fix[k] = lines[k].includes('*') ? lines[k].trim() : '*' + lines[k].trim() + '*';
      fix[j] = '*' + lines[j].trim();
      return;
    }
  }

  // 블록마다 data-l(줄 번호)을 붙여서 위치 저장과 목차 이동에 쓴다
  function render(lines, start, end, nested, names, tails = {}) {
    // names: {이름: 'char'|'me'}. me의 말은 다음 이름이 나올 때까지 me 클래스를 붙인다
    const role = l => roleOf(l, names);
    let me = false;
    if (names) {
      for (let j = start - 1; j >= 0; j--) { const r = role(lines[j]); if (r) { me = r === 'me'; break; } }
      lines = lines.slice(); // 이름을 떼어낸 줄로 바꿔 쓰므로 복사
    }
    let out = '', gap = false;
    const fix = {};
    const add = (tag, cls, line, html, style) => {
      cls = (cls + (gap ? ' gap' : '') + (me ? ' me' : '')).trim(); gap = false;
      out += '<' + tag + (cls ? ' class="' + cls + '"' : '') + (style ? ' style="' + style + '"' : '') +
        (nested ? '' : ' data-l="' + line + '"') + '>' + html + (tag === 'hr' ? '' : '</' + tag + '>');
    };
    for (let i = start; i < end; i++) {
      const r = role(lines[i]);
      if (r) {
        const w = WHO.exec(lines[i]);
        me = r === 'me';
        const t = Object.hasOwn(tails, w[1]) && w[2].startsWith(tails[w[1]]) && /^\s*[:：]/.test(w[2].slice(tails[w[1]].length)) ? tails[w[1]] : '';
        add('p', 'who', i, esc(w[1] + (t && ': ' + t)));
        lines[i] = t ? w[2].slice(t.length).replace(/^\s*[:：]\s*/, '') : w[2];
        if (!lines[i]) continue;
      }
      let line = lines[i];
      if (!line.trim()) { gap = true; continue; }
      if (isFence(line)) {
        const c = closeFence(lines, i, end, role), at = line.lastIndexOf('```');
        if (c > 0) {
          const before = line.slice(0, at).trim(), after = line.slice(at + 3).trim(), k = lines[c].indexOf('```');
          if (before) add('p', '', i, inline(before));
          const body = [];
          if (after && !/^[\w+-]+$/.test(after)) body.push([i, after]); // 영문 한 단어는 언어 이름
          for (let j = i + 1; j < c; j++) body.push([j, lines[j]]);
          if (lines[c].slice(0, k).trim()) body.push([c, lines[c].slice(0, k)]);
          // 줄마다 따로 그려야 위치 저장과 링 이동이 줄 단위로 된다
          body.forEach(([n, l], x) => add('p', 'code' + (x ? '' : ' first') + (x === body.length - 1 ? ' last' : ''), n, esc(l) || '&#8203;'));
          lines = lines.slice(); lines[c] = lines[c].slice(k + 3); i = c - 1; // 닫는 줄 뒤에 남은 글
          if (!lines[c].trim()) i = c;
          continue;
        }
        line = lines[i].replace('```', ''); // 짝이 없는 기호는 지운다
        if (!line.trim()) continue;
      }
      if (HR.test(line)) { add('hr', '', i, ''); continue; }
      const h = headingOf(line);
      if (h) { add('h' + Math.min(h.level, 4), '', i, inline(h.text)); continue; }
      if (/^\s*>/.test(line)) {
        const from = i, q = [];
        while (i < end && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''));
        i--;
        add('blockquote', '', from, render(q, 0, q.length, true)); continue;
      }
      if (line.includes('|') && i + 1 < end && lines[i + 1].includes('|') && TSEP.test(lines[i + 1])) {
        const from = i;
        let t = '<table><tr>' + cells(line).map(c => '<th>' + c + '</th>').join('') + '</tr>';
        for (i += 2; i < end && lines[i].includes('|'); i++)
          t += '<tr>' + cells(lines[i]).map(c => '<td>' + c + '</td>').join('') + '</tr>';
        i--;
        add('div', 'table', from, t + '</table>'); continue;
      }
      const m = LIST.exec(line);
      if (m) {
        const depth = Math.min(4, Math.floor(m[1].replace(/\t/g, '  ').length / 2));
        const mark = /\d/.test(m[2]) ? m[2] : '•';
        add('div', 'li', i, '<span>' + mark + '</span><span>' + inline(m[3]) + '</span>', depth ? 'margin-left:' + depth * 1.2 + 'em' : '');
        continue;
      }
      if (line !== lines[i]) { add('p', '', i, inline(line.trim())); continue; }
      if (!fix[i]) spanFix(lines, i, end, fix);
      add('p', '', i, inline(fix[i] || line.trim()));
    }
    return out;
  }

  return { decode, speakers, index, render, inline, headingOf };
})();
if (typeof module !== 'undefined') module.exports = Parser;
