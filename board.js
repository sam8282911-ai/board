/* 질문·후기 게시판
   글은 관리자의 구글 시트에 저장되고(구글 Apps Script 서버), 이 쪽은 받은 글을 글자 그대로만 보여 줍니다.
   글쓴이가 쓴 내용은 HTML로 넣지 않습니다(모두 textContent로 넣습니다). */
'use strict';
(() => {
  const API = (document.querySelector('meta[name="board-api"]') || {}).content || '';

  // 게시판에서 고를 수 있는 앱. 새 앱을 넣으려면 여기에 한 줄 더하면 됩니다(id는 영어 소문자).
  const APPS = [
    { id: 'sermon', name: '설교 원고 자동넘김' },
    { id: 'names', name: '성도님들 이름 외우기' },
    { id: 'etc', name: '그 밖의 이야기' }
  ];
  const BOARDS = {
    qna: {
      name: '질문과 답변', write: '질문 쓰기',
      intro: '앱을 쓰시다 궁금한 점이나 고쳤으면 하는 점을 남겨 주세요. 만든 사람이 직접 답합니다.',
      empty: '아직 질문이 없습니다. 첫 질문을 남겨 주세요.'
    },
    review: {
      name: '사용 후기', write: '후기 쓰기',
      intro: '써 보신 소감을 나눠 주세요. 좋았던 점도, 아쉬운 점도 다음 판을 만드는 데 큰 힘이 됩니다.',
      empty: '아직 후기가 없습니다. 첫 후기를 남겨 주세요.'
    }
  };
  const ADMIN_NAME = '황성민 전도사';
  const RESERVED_NAME = /관리자|운영자|황성민|개발자|^익명/;
  const FIELD = {
    app: '어느 앱 이야기인지 골라 주세요.',
    name: '이름은 2~20자로 적어 주세요.',
    name_reserved: '그 이름은 쓸 수 없습니다. 본인 이름이나 별명을 적어 주세요.',
    pw: '글 비밀번호는 4~30자로 정해 주세요.',
    rating: '별점을 골라 주세요.',
    title: '제목은 2~80자로 적어 주세요.',
    content: '내용은 5~4000자로 적어 주세요.',
    links: '인터넷 주소(링크)는 3개까지만 적을 수 있습니다.',
    agree: '맨 아래 동의 칸에 표시해 주세요.',
    answer: '답변은 4000자까지 적을 수 있습니다.'
  };
  const ERR = {
    not_ready: '게시판을 준비하고 있습니다. 조금 뒤에 다시 와 주세요.',
    offline: '인터넷에 연결되어 있지 않습니다. 연결을 확인한 뒤 다시 해 보세요.',
    network: '게시판 서버에 연결하지 못했습니다. 잠시 뒤 다시 해 보세요.',
    server: '게시판 서버에 문제가 생겼습니다. 잠시 뒤 다시 해 보세요.',
    busy: '글이 한꺼번에 몰려 잠시 바쁩니다. 다시 눌러 주세요.',
    too_fast: '방금 다른 글이 올라왔습니다. 10초쯤 뒤에 다시 눌러 주세요.',
    too_many: '글이 한꺼번에 많이 올라와 잠시 막아 두었습니다. 한 시간쯤 뒤에 다시 써 주세요.',
    form: '글쓰기 화면을 오래 열어 두셔서 다시 준비했습니다. 한 번 더 눌러 주세요.',
    bad_pw: '비밀번호가 맞지 않습니다.',
    locked: '비밀번호를 여러 번 틀려 15분 동안 막아 두었습니다. 잠시 뒤 다시 해 보세요.',
    not_found: '글을 찾을 수 없습니다. 지워졌거나 아직 공개되지 않은 글입니다.',
    bad_token: '관리자 로그인이 풀렸습니다. 다시 들어와 주세요.',
    bad_code: '설정 코드가 맞지 않습니다.',
    no_admin: '관리자 비밀번호가 아직 정해지지 않았습니다.',
    no_setup: '설정 코드가 없습니다. 구글 Apps Script에서 resetAdmin을 실행하면 새 설정 코드가 나옵니다.',
    bad_input: '적으신 내용을 다시 확인해 주세요.'
  };

  const $ = (s, r = document) => r.querySelector(s);
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // 화면 조각 만들기. 글자는 모두 textContent로 들어갑니다.
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat(9)) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c));
    return e;
  }

  class BoardError extends Error {
    constructor(code, field) { super(code); this.code = code; this.field = field; }
  }

  function load(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function store(k, v) { try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) { /* 저장 못 해도 괜찮습니다 */ } }

  const st = {
    app: firstApp(),          // 목록에서 고른 앱('' = 전체)
    admin: readAdmin(),       // { token, exp } 또는 null
    cfg: null, form: '', formAt: 0,
    pw: new Map(),            // 이번에 넣은 글 비밀번호(비밀글 열기, 고치기에 씁니다). 창을 닫으면 사라집니다.
    seq: 0, first: true
  };

  function firstApp() {
    const q = new URLSearchParams(location.search).get('app');
    if (q && APPS.some(a => a.id === q)) { store('board-app', q); return q; }
    const s = load('board-app');
    return APPS.some(a => a.id === s) ? s : '';
  }

  /* ───────────── 서버와 주고받기 ───────────── */

  async function api(q, post) {
    if (!API) throw new BoardError('not_ready');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 30000);
    let res;
    try {
      res = post
        ? await fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(q), credentials: 'omit', signal: ctl.signal })
        : await fetch(API + '?' + new URLSearchParams(q), { credentials: 'omit', signal: ctl.signal });
    } catch (e) {
      throw new BoardError(navigator.onLine === false ? 'offline' : 'network');
    } finally {
      clearTimeout(timer);
    }
    let j = null;
    try { j = await res.json(); } catch (e) { j = null; }
    if (!j) throw new BoardError(res.ok ? 'server' : 'network');
    if (!j.ok) {
      const e = new BoardError(j.err || 'server', j.field);
      if (e.code === 'bad_token') dropAdmin();
      throw e;
    }
    return j;
  }

  async function config(force) {
    if (!force && st.cfg && Date.now() - st.formAt < 5 * 3600e3) return st.cfg;
    const c = await api({ a: 'config' });
    st.cfg = c; st.form = c.form || ''; st.formAt = Date.now();
    return c;
  }

  // 비밀글 설정: choose = 글쓴이가 고름, all = 모든 새 글을 비밀글로, off = 쓰지 않음.
  // 서버가 아직 알려 주지 않았으면(예전 서버) 처음 정한 대로 질문은 choose, 후기는 off 입니다.
  const PRIV = { choose: '글쓴이가 고름', all: '모든 글을 비밀글로', off: '비밀글 안 씀' };
  function privOf(board) {
    const m = st.cfg && st.cfg.priv && st.cfg.priv[board];
    return PRIV[m] ? m : (board === 'qna' ? 'choose' : 'off');
  }

  /* ───────────── 관리자 표시 ───────────── */

  function readAdmin() {
    try {
      const a = JSON.parse(load('board-admin') || 'null');
      if (a && a.token && a.exp > Date.now()) return a;
    } catch (e) { /* 깨졌으면 지웁니다 */ }
    store('board-admin', null);
    return null;
  }
  function setAdmin(token) {
    st.admin = { token, exp: Number(String(token).split('.')[0]) || Date.now() + 3600e3 };
    store('board-admin', JSON.stringify(st.admin));
    paintAdminBar();
  }
  function dropAdmin() { st.admin = null; store('board-admin', null); paintAdminBar(); }
  function paintAdminBar() {
    const bar = $('#adminbar');
    if (!st.admin) { bar.hidden = true; bar.replaceChildren(); return; }
    bar.hidden = false;
    bar.replaceChildren(
      h('span', { text: '관리자로 보는 중입니다.' }),
      h('a', { href: '#admin', text: '관리' }),
      h('a', { href: '#notice', text: '공지 쓰기' }),
      h('button', { type: 'button', text: '나가기', onclick: () => { dropAdmin(); toast('관리자에서 나왔습니다.'); render(); } }));
  }

  /* ───────────── 화면 고르기 ───────────── */

  function parseHash() {
    let raw = location.hash.replace(/^#/, '');
    try { raw = decodeURIComponent(raw); } catch (e) { /* 그대로 씁니다 */ }
    const i = raw.indexOf('?');
    const path = i < 0 ? raw : raw.slice(0, i);
    return { parts: path.split('/').filter(Boolean), q: new URLSearchParams(i < 0 ? '' : raw.slice(i + 1)) };
  }

  async function render() {
    const seq = ++st.seq;
    const alive = () => seq === st.seq;
    const { parts, q } = parseHash();
    const view = $('#view');
    view.replaceChildren();
    if (!st.first) window.scrollTo(0, 0);
    if (st.admin && st.admin.exp <= Date.now()) dropAdmin();
    const num = s => (/^\d{1,9}$/.test(s || '') ? Number(s) : 0);
    try {
      if (!API) return notReady(view);
      const [r0, r1] = parts;
      if (r0 === 'post' && num(r1)) return await showPost(view, num(r1), alive);
      if (r0 === 'write' && BOARDS[r1]) return await showWrite(view, r1, null, alive);
      if (r0 === 'edit' && num(r1)) return await showEdit(view, num(r1), alive);
      if (r0 === 'admin') return await showAdmin(view, alive);
      if (r0 === 'notice') return await showNotice(view, num(r1), alive);
      return await showList(view, BOARDS[r0] ? r0 : 'qna', Math.max(1, num(q.get('page')) || 1), alive);
    } finally {
      if (alive() && !st.first) { const t = view.querySelector('h1'); if (t) t.focus({ preventScroll: true }); }
      st.first = false;
    }
  }

  function paintNav(board, chips) {
    document.querySelectorAll('.tabs a').forEach(a => {
      if (a.dataset.board === board) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    $('#apps').hidden = !chips;
  }

  function paintChips() {
    const box = $('#apps');
    const all = [{ id: '', name: '전체' }].concat(APPS);
    box.replaceChildren(...all.map(a => h('button', {
      type: 'button', class: 'chip', 'aria-pressed': String(st.app === a.id), text: a.name,
      onclick: () => {
        if (st.app === a.id) return;
        st.app = a.id;
        store('board-app', a.id || null);
        box.querySelectorAll('.chip').forEach((c, i) => c.setAttribute('aria-pressed', String(all[i].id === a.id)));
        const b = BOARDS[parseHash().parts[0]] ? parseHash().parts[0] : 'qna';
        if (location.hash === '#' + b || (!location.hash && b === 'qna')) render(); else location.hash = '#' + b;
      }
    })));
  }

  function setTitle(t) { document.title = (t ? t + ' · ' : '') + '질문·후기 게시판'; }

  function notReady(view) {
    paintNav(null, false);
    view.append(h('div', { class: 'card' },
      h('h1', { tabindex: '-1', text: '게시판을 준비하고 있습니다' }),
      h('p', { text: '곧 문을 엽니다. 그동안 궁금한 점은 메일(8282911a@naver.com)이나 카카오톡(ID 8282911a)으로 보내 주세요.' })));
  }

  /* ───────────── 목록 ───────────── */

  async function showList(view, board, page, alive) {
    const info = BOARDS[board];
    paintNav(board, true);
    setTitle(info.name);
    view.append(
      h('h1', { class: 'vh', tabindex: '-1', text: info.name + (st.app ? ' · ' + appName(st.app) : '') }),
      h('div', { class: 'intro' }, h('p', { text: info.intro }), h('a', { class: 'btn primary', href: '#write/' + board, text: info.write })));
    const box = h('div', { class: 'list', 'aria-busy': 'true' }, loading());
    view.append(box);
    let r;
    try {
      const q = { a: 'list', board, app: st.app || 'all', page };
      r = st.admin ? await api(Object.assign(q, { a: 'admin', op: 'list', token: st.admin.token }), true) : await api(q);
    } catch (e) {
      if (!alive()) return;
      box.removeAttribute('aria-busy');
      box.replaceChildren(errorBox(e));
      return;
    }
    if (!alive()) return;
    box.removeAttribute('aria-busy');
    const kids = [];
    if (r.waiting) kids.push(h('p', { class: 'note', text: '공개를 기다리는 글이 ' + r.waiting + '개 있습니다. 글을 열어 ‘공개하기’를 누르면 보입니다.' }));
    r.notices.forEach(p => kids.push(row(p, true)));
    r.items.forEach(p => kids.push(row(p, false)));
    if (!r.items.length) {
      kids.push(h('p', { class: 'empty', text: st.app ? '‘' + appName(st.app) + '’에 대한 ' + (board === 'qna' ? '질문이' : '후기가') + ' 아직 없습니다.' : info.empty }));
    }
    box.replaceChildren(...kids);
    if (r.pages > 1) view.append(pager(board, r.page, r.pages));
  }

  function row(p, pinned) {
    const title = p.secret && !p.title ? '비밀글입니다' : p.title;
    return h('a', { class: 'item' + (pinned ? ' pinned' : ''), href: '#post/' + p.id },
      h('span', { class: 'tags' },
        pinned ? h('span', { class: 'tag notice', text: '공지' }) : null,
        h('span', { class: 'tag', text: appName(p.app) }),
        p.board === 'qna' ? (p.answered ? h('span', { class: 'tag done', text: '답변 완료' }) : h('span', { class: 'tag wait', text: '답변 전' })) : null,
        statusTag(p)),
      h('span', { class: 'ttl' }, p.secret ? h('span', { 'aria-label': '비밀글', text: '🔒 ' }) : null, title),
      h('span', { class: 'meta' }, p.name, ' · ', fmtDay(p.ts), p.board === 'review' && p.rating ? [' · ', stars(p.rating)] : null));
  }

  function statusTag(p) {
    if (p.status === 'hidden') return h('span', { class: 'tag hidden', text: '숨김' });
    if (p.status === 'wait') return h('span', { class: 'tag hidden', text: '공개 전' });
    return null;
  }

  function pager(board, page, pages) {
    const link = (n, label, rel) => h('a', { class: 'btn', href: '#' + board + (n > 1 ? '?page=' + n : ''), rel }, label);
    return h('nav', { class: 'pager', 'aria-label': '쪽 넘기기' },
      page > 1 ? link(page - 1, '‹ 앞 쪽', 'prev') : h('span'),
      h('span', { class: 'pg', text: page + ' / ' + pages + '쪽' }),
      page < pages ? link(page + 1, '다음 쪽 ›', 'next') : h('span'));
  }

  /* ───────────── 글 보기 ───────────── */

  async function showPost(view, id, alive) {
    paintNav(null, false);
    const box = h('div', { 'aria-busy': 'true' }, loading());
    view.append(box);
    let p;
    try { p = (await loadPost(id)).post; } catch (e) {
      if (!alive()) return;
      box.removeAttribute('aria-busy');
      box.replaceChildren(errorBox(e), h('p', {}, h('a', { class: 'back', href: '#qna', text: '‹ 게시판으로' })));
      return;
    }
    if (!alive()) return;
    paintNav(BOARDS[p.board] ? p.board : null, false);
    setTitle(p.locked ? '비밀글' : p.title);
    box.replaceWith(postView(p));
  }

  async function loadPost(id) {
    if (st.admin) return api({ a: 'get', id, token: st.admin.token }, true);
    if (st.pw.has(id)) {
      try { return await api({ a: 'get', id, pw: st.pw.get(id) }, true); } catch (e) {
        if (e.code !== 'bad_pw' && e.code !== 'locked') throw e;
        st.pw.delete(id);
      }
    }
    return api({ a: 'get', id });
  }

  function postView(p) {
    const list = BOARDS[p.board] ? p.board : 'qna';
    const art = h('article', { class: 'post' },
      h('a', { class: 'back', href: '#' + list, text: '‹ ' + BOARDS[list].name + ' 목록' }),
      h('div', { class: 'tags' },
        p.board === 'notice' ? h('span', { class: 'tag notice', text: '공지' }) : null,
        h('span', { class: 'tag', text: appName(p.app) }),
        p.board === 'qna' ? (p.answered ? h('span', { class: 'tag done', text: '답변 완료' }) : h('span', { class: 'tag wait', text: '답변 전' })) : null,
        statusTag(p)),
      h('h1', { class: 'ptitle', tabindex: '-1' }, p.secret ? h('span', { 'aria-label': '비밀글', text: '🔒 ' }) : null, p.locked ? '비밀글입니다' : p.title),
      h('p', { class: 'meta' }, p.name, ' · ', time(p.ts), p.edited ? ' · 고침' : ''));
    if (p.board === 'review' && p.rating) art.append(h('p', { class: 'rating' }, stars(p.rating)));
    if (p.locked) {
      art.append(unlockBox(p, art));
    } else {
      art.append(h('div', { class: 'body', text: p.content }));
      if (p.answer) {
        art.append(h('section', { class: 'answer', 'aria-label': '답변' },
          h('h2', { text: ADMIN_NAME + '의 답변' }),
          h('p', { class: 'meta' }, time(p.answeredAt)),
          h('div', { class: 'body', text: p.answer })));
      } else if (p.board === 'qna') {
        art.append(h('p', { class: 'pending', text: '아직 답변 전입니다. 확인하는 대로 이 글 아래에 답해 드리겠습니다.' }));
      }
    }
    if (st.admin) art.append(adminTools(p));
    else if (p.board !== 'notice') art.append(ownerTools(p));
    return art;
  }

  function unlockBox(p, art) {
    const pw = pwInput('current-password', '30', '글 비밀번호');
    const msg = h('p', { class: 'msg', role: 'alert' });
    const btn = h('button', { class: 'btn primary', type: 'submit', text: '열기' });
    return h('div', { class: 'lockbox' },
      h('p', { text: '글쓴이와 관리자만 볼 수 있는 글입니다. 글을 쓴 분이라면 글 비밀번호를 넣어 주세요.' }),
      h('form', {
        class: 'pwrow', novalidate: true,
        onsubmit: async ev => {
          ev.preventDefault();
          if (!pw.value) { msg.textContent = '글 비밀번호를 넣어 주세요.'; pw.focus(); return; }
          btn.disabled = true; msg.textContent = '';
          try {
            const r = await api({ a: 'get', id: p.id, pw: pw.value }, true);
            st.pw.set(p.id, pw.value);
            setTitle(r.post.title);
            art.replaceWith(postView(r.post));
          } catch (e) { msg.textContent = errText(e); pw.select(); } finally { btn.disabled = false; }
        }
      }, pw, btn),
      msg);
  }

  function ownerTools(p) {
    const panel = h('div', { class: 'panel', hidden: true });
    const open = mode => {
      const del = mode === 'del';
      if (!del && st.pw.has(p.id)) { location.hash = '#edit/' + p.id; return; }
      const pw = pwInput('current-password', '30', '글 비밀번호');
      if (st.pw.has(p.id)) pw.value = st.pw.get(p.id);
      const msg = h('p', { class: 'msg', role: 'alert' });
      const ok = h('button', { class: 'btn ' + (del ? 'danger' : 'primary'), type: 'submit', text: del ? '지우기' : '고치러 가기' });
      panel.replaceChildren(
        h('p', { text: del ? '이 글을 지울까요? 글을 쓸 때 정한 비밀번호를 넣어 주세요. 지운 글은 되살릴 수 없습니다.' : '글을 쓸 때 정한 비밀번호를 넣어 주세요.' }),
        h('form', {
          class: 'pwrow', novalidate: true,
          onsubmit: async ev => {
            ev.preventDefault();
            if (!pw.value) { msg.textContent = '글 비밀번호를 넣어 주세요.'; pw.focus(); return; }
            ok.disabled = true; msg.textContent = '';
            try {
              if (del) {
                await api({ a: 'del', id: p.id, pw: pw.value }, true);
                st.pw.delete(p.id);
                toast('글을 지웠습니다.');
                location.hash = '#' + (BOARDS[p.board] ? p.board : 'qna');
              } else {
                await api({ a: 'get', id: p.id, pw: pw.value }, true);   // 비밀번호가 맞는지 먼저 봅니다
                st.pw.set(p.id, pw.value);
                location.hash = '#edit/' + p.id;
              }
            } catch (e) { msg.textContent = errText(e); pw.select(); } finally { ok.disabled = false; }
          }
        }, pw, ok, h('button', { class: 'btn', type: 'button', text: '그만두기', onclick: () => { panel.hidden = true; panel.replaceChildren(); } })),
        msg);
      panel.hidden = false;
      pw.focus();
    };
    return h('div', { class: 'owner' },
      h('button', { class: 'btn', type: 'button', text: '글 고치기', onclick: () => open('edit') }),
      h('button', { class: 'btn', type: 'button', text: '글 지우기', onclick: () => open('del') }),
      panel);
  }

  function adminTools(p) {
    const msg = h('p', { class: 'msg', role: 'alert' });
    const box = h('section', { class: 'tools', 'aria-label': '관리자 도구' }, h('h2', { text: '관리자 도구' }));
    if (p.board === 'notice') {
      box.append(h('div', { class: 'row' }, h('a', { class: 'btn', href: '#notice/' + p.id, text: '공지 고치기' }), delButton(p, msg)), msg);
      return box;
    }
    const ta = h('textarea', { maxlength: '4000', placeholder: p.board === 'qna' ? '이 질문에 대한 답변을 적어 주세요.' : '이 후기에 남길 답글을 적어 주세요.' });
    ta.value = p.answer || '';
    box.append(
      field(p.answer ? '답변 고치기' : '답변 쓰기', ta),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', text: '답변 저장', onclick: e => adminDo(e.currentTarget, { op: 'answer', id: p.id, text: ta.value }, msg, ta.value.trim() ? '답변을 저장했습니다.' : '답변을 지웠습니다.') }),
        p.answer ? h('button', { class: 'btn', type: 'button', text: '답변 지우기', onclick: e => adminDo(e.currentTarget, { op: 'answer', id: p.id, text: '' }, msg, '답변을 지웠습니다.') }) : null),
      h('div', { class: 'row' },
        p.status === 'show'
          ? h('button', { class: 'btn', type: 'button', text: '숨기기', onclick: e => adminDo(e.currentTarget, { op: 'status', id: p.id, status: 'hidden' }, msg, '글을 숨겼습니다. 이제 관리자에게만 보입니다.') })
          : h('button', { class: 'btn', type: 'button', text: p.status === 'wait' ? '공개하기' : '다시 보이기', onclick: e => adminDo(e.currentTarget, { op: 'status', id: p.id, status: 'show' }, msg, '글을 공개했습니다.') }),
        p.secret
          ? h('button', { class: 'btn', type: 'button', text: '비밀글 풀기', onclick: e => adminDo(e.currentTarget, { op: 'secret', id: p.id, on: false }, msg, '비밀글을 풀었습니다. 이제 누구나 볼 수 있습니다.') })
          : h('button', { class: 'btn', type: 'button', text: '🔒 비밀글로 바꾸기', onclick: e => adminDo(e.currentTarget, { op: 'secret', id: p.id, on: true }, msg, '비밀글로 바꿨습니다. 이제 글쓴이와 관리자만 볼 수 있습니다.') }),
        delButton(p, msg)),
      msg);
    return box;
  }

  function delButton(p, msg) {
    let armed = false, timer = 0;
    const b = h('button', {
      class: 'btn danger', type: 'button', text: '글 지우기',
      onclick: async () => {
        if (!armed) {
          armed = true; b.textContent = '정말 지우기';
          timer = setTimeout(() => { armed = false; b.textContent = '글 지우기'; }, 5000);
          return;
        }
        clearTimeout(timer);
        armed = false; b.textContent = '글 지우기';
        if (await adminDo(b, { op: 'del', id: p.id }, msg, '글을 지웠습니다.', true)) location.hash = '#' + (BOARDS[p.board] ? p.board : 'qna');
      }
    });
    return b;
  }

  async function adminDo(btn, q, msg, done, stay) {
    if (!st.admin) { location.hash = '#admin'; return false; }
    btn.disabled = true; msg.textContent = '';
    try {
      await api(Object.assign({ a: 'admin', token: st.admin.token }, q), true);
      toast(done);
      if (!stay) render();
      return true;
    } catch (e) {
      msg.textContent = errText(e);
      if (e.code === 'bad_token') setTimeout(() => { location.hash = '#admin'; }, 1500);
      return false;
    } finally { btn.disabled = false; }
  }

  /* ───────────── 글쓰기·고치기 ───────────── */

  async function showEdit(view, id, alive) {
    paintNav(null, false);
    if (!st.pw.has(id)) { location.replace('#post/' + id); return; }
    const box = h('div', { 'aria-busy': 'true' }, loading());
    view.append(box);
    let p;
    try { p = (await api({ a: 'get', id, pw: st.pw.get(id) }, true)).post; } catch (e) {
      if (!alive()) return;
      box.removeAttribute('aria-busy');
      box.replaceChildren(errorBox(e));
      return;
    }
    if (!alive()) return;
    box.remove();
    showWrite(view, p.board, p, alive);
  }

  function showWrite(view, board, p, alive) {
    const editing = !!p;
    const info = BOARDS[board];
    paintNav(board, false);
    setTitle(editing ? '글 고치기' : info.write);
    const draftKey = 'board-draft-' + board;
    let draft = {};
    if (!editing) { try { draft = JSON.parse(load(draftKey) || '{}') || {}; } catch (e) { draft = {}; } }

    const appSel = h('select', { name: 'app' }, h('option', { value: '', text: '앱을 골라 주세요' }), APPS.map(a => h('option', { value: a.id, text: a.name })));
    appSel.value = editing ? p.app : (draft.app || st.app || '');
    const name = h('input', { type: 'text', name: 'name', maxlength: '20', autocomplete: 'nickname' });
    name.value = draft.name || '';
    const pw = pwInput('new-password', '30');
    const title = h('input', { type: 'text', name: 'title', maxlength: '80' });
    title.value = editing ? p.title : (draft.title || '');
    const content = h('textarea', { name: 'content', maxlength: '4000', rows: '10' });
    content.value = editing ? p.content : (draft.content || '');
    const count = h('small', { class: 'count' });
    const recount = () => { count.textContent = content.value.length + ' / 4000자'; };
    content.addEventListener('input', recount);
    recount();
    const rate = board === 'review' ? ratingInput(editing ? p.rating : (draft.rating || 0)) : null;
    // 비밀글: 관리자가 게시판마다 정한 대로(글쓴이가 고름 / 모두 비밀글 / 쓰지 않음) 보여 줍니다.
    const secret = h('input', { type: 'checkbox', name: 'secret' });
    secret.checked = editing ? !!p.secret : !!draft.secret;
    const secretBox = h('label', { class: 'check', hidden: true }, secret, h('span', {}, h('b', { text: '비밀글로 쓰기' }), ' — 글쓴이와 관리자만 볼 수 있습니다.'));
    const secretAll = h('p', { class: 'note lock', hidden: true }, h('b', { text: '🔒 이 게시판의 글은 모두 비밀글로 올라갑니다.' }), ' 글쓴이와 관리자만 볼 수 있습니다.');
    const paintSecret = () => {
      const m = privOf(board);
      secretBox.hidden = m !== 'choose';
      secretAll.hidden = m !== 'all';
    };
    paintSecret();
    config().then(() => { if (alive()) paintSecret(); }).catch(() => { /* 올릴 때 다시 받습니다 */ });
    const agree = editing ? null : h('input', { type: 'checkbox', name: 'agree' });
    const hp = h('input', { type: 'text', name: 'homepage', tabindex: '-1', autocomplete: 'off' });
    const msg = h('p', { class: 'msg', role: 'alert' });
    const label = editing ? '고친 글 올리기' : '올리기';
    const btn = h('button', { class: 'btn primary', type: 'submit', text: label });
    const saveDraft = () => {
      if (editing) return;
      store(draftKey, JSON.stringify({ app: appSel.value, name: name.value, title: title.value, content: content.value, rating: rate ? rate.get() : 0, secret: secret.checked }));
    };

    view.append(h('form', { class: 'write', novalidate: true, oninput: saveDraft, onchange: saveDraft, onsubmit: ev => { ev.preventDefault(); send(); } },
      h('h1', { tabindex: '-1', text: editing ? '글 고치기' : info.write }),
      h('p', { class: 'lead', text: editing ? '고친 글에는 ‘고침’ 표시가 붙습니다.' : '이름과 글은 누구나 볼 수 있습니다. 전화번호나 주소 같은 개인정보는 적지 마세요.' }),
      field('어느 앱 이야기인가요?', appSel),
      editing
        ? field('이름', h('div', { class: 'fixed', text: p.name }))
        : h('div', { class: 'two' },
          field('이름', name, '실명이나 별명을 적어 주세요.'),
          field('글 비밀번호', pw, '글을 고치거나 지울 때 씁니다. 4자 이상.')),
      rate ? h('div', { class: 'field', role: 'group', 'aria-label': '별점' }, h('span', { class: 'lbl', text: '별점' }), rate) : null,
      field('제목', title),
      field('내용', content),
      count,
      secretBox, secretAll,
      agree ? h('label', { class: 'check' }, agree, h('span', {}, '이름과 글을 이 게시판에 올리는 데 동의합니다. ', h('a', { href: 'privacy.html', target: '_blank', rel: 'noopener', text: '개인정보 처리 안내' }))) : null,
      h('div', { class: 'hp', 'aria-hidden': 'true' }, h('label', {}, '홈페이지 ', hp)),
      msg,
      h('div', { class: 'actions' }, btn, h('a', { class: 'btn', href: editing ? '#post/' + p.id : '#' + board, text: '그만두기' }))));

    function fail(code, text) {
      msg.textContent = text || FIELD[code] || ERR.bad_input;
      const target = { app: appSel, name, name_reserved: name, pw, title, content, links: content, agree, rating: rate && rate.querySelector('button') }[code];
      if (target && target.focus) target.focus();
    }

    async function send() {
      msg.textContent = '';
      const m = privOf(board);
      const d = { app: appSel.value, title: title.value.trim(), content: content.value.trim(), secret: m === 'all' || (m === 'choose' && secret.checked), rating: rate ? rate.get() : 0 };
      if (!editing) { d.name = name.value.trim(); d.pw = pw.value; }
      const bad = check(d, board, editing);
      if (bad) return fail(bad);
      if (agree && !agree.checked) return fail('agree');
      btn.disabled = true; btn.textContent = '올리는 중…';
      try {
        if (editing) {
          await api(Object.assign({ a: 'edit', id: p.id, pw: st.pw.get(p.id) }, d), true);
          toast('글을 고쳤습니다.');
          location.hash = '#post/' + p.id;
          return;
        }
        const post = async () => {
          await config();
          const wait = 3300 - (Date.now() - st.formAt);   // 서버는 글쓰기 화면을 연 지 3초가 안 된 글을 받지 않습니다
          if (wait > 0) await sleep(wait);
          return api(Object.assign({ a: 'write', board, form: st.form, hp: hp.value, agree: true }, d), true);
        };
        let r;
        try { r = await post(); } catch (e) {
          if (e.code !== 'form') throw e;
          st.cfg = null;
          r = await post();
        }
        store(draftKey, null);
        if (!r.id) { location.hash = '#' + board; return; }
        st.pw.set(r.id, d.pw);
        if (r.wait) {
          toast('글을 받았습니다. 관리자가 확인한 뒤 공개됩니다.');
          location.hash = '#' + board;
        } else {
          toast(board === 'qna' ? '질문을 올렸습니다.' : '후기를 올렸습니다. 고맙습니다!');
          location.hash = '#post/' + r.id;
        }
      } catch (e) {
        fail(e.code === 'bad_input' ? e.field : '', errText(e));
      } finally {
        btn.disabled = false; btn.textContent = label;
      }
    }
  }

  function check(d, board, editing) {
    if (!d.app) return 'app';
    if (!editing) {
      if (d.name.length < 2 || d.name.length > 20) return 'name';
      if (RESERVED_NAME.test(d.name)) return 'name_reserved';
      if (d.pw.length < 4 || d.pw.length > 30) return 'pw';
    }
    if (board === 'review' && !d.rating) return 'rating';
    if (d.title.length < 2 || d.title.length > 80) return 'title';
    if (d.content.length < 5 || d.content.length > 4000) return 'content';
    if ((d.content.match(/https?:\/\//gi) || []).length > 3) return 'links';
    return '';
  }

  function ratingInput(v) {
    const words = ['눌러서 고르세요', '아쉬워요', '그저 그래요', '괜찮아요', '좋아요', '아주 좋아요'];
    const label = h('span', { class: 'rate-label' });
    const btns = [1, 2, 3, 4, 5].map(n => h('button', { type: 'button', class: 'star', 'aria-label': '별 ' + n + '개', onclick: () => set(n) }, '★'));
    const wrap = h('div', { class: 'rate' }, btns, label);
    function set(n) {
      v = n;
      btns.forEach((b, i) => { b.classList.toggle('on', i < n); b.setAttribute('aria-pressed', String(i + 1 === n)); });
      label.textContent = words[n] || words[0];
      wrap.dispatchEvent(new Event('change', { bubbles: true }));
    }
    set(v || 0);
    wrap.get = () => v;
    return wrap;
  }

  /* ───────────── 관리자 ───────────── */

  async function showAdmin(view, alive) {
    paintNav(null, false);
    setTitle('관리자');
    if (st.admin) { view.append(adminPanel()); return; }
    const box = h('div', { 'aria-busy': 'true' }, loading());
    view.append(box);
    let c;
    try { c = await config(true); } catch (e) {
      if (!alive()) return;
      box.removeAttribute('aria-busy');
      box.replaceChildren(errorBox(e));
      return;
    }
    if (!alive()) return;
    box.replaceWith(c.setup ? setupCard() : c.admin ? loginCard() : h('div', { class: 'card' }, h('h1', { tabindex: '-1', text: '관리자' }), h('p', { text: ERR.no_setup })));
  }

  function loginCard() {
    const pw = pwInput('current-password', '64');
    const msg = h('p', { class: 'msg', role: 'alert' });
    const btn = h('button', { class: 'btn primary', type: 'submit', text: '들어가기' });
    return h('div', { class: 'card' },
      h('h1', { tabindex: '-1', text: '관리자 들어가기' }),
      h('p', { text: '관리자만 들어올 수 있습니다. 관리자는 비밀글과 숨긴 글을 보고, 답변을 쓰고, 글을 숨기거나 지울 수 있습니다.' }),
      h('form', {
        novalidate: true,
        onsubmit: async ev => {
          ev.preventDefault();
          if (!pw.value) { msg.textContent = '비밀번호를 넣어 주세요.'; pw.focus(); return; }
          btn.disabled = true; msg.textContent = '';
          try {
            const r = await api({ a: 'login', pw: pw.value }, true);
            setAdmin(r.token);
            toast('관리자로 들어왔습니다.');
            location.hash = '#qna';
          } catch (e) { msg.textContent = errText(e); pw.select(); } finally { btn.disabled = false; }
        }
      }, field('관리자 비밀번호', pw), msg, h('div', { class: 'actions' }, btn)));
  }

  function setupCard() {
    const code = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: '12', placeholder: 'ABCD-EFGH' });
    const pw = pwInput('new-password', '64');
    const pw2 = pwInput('new-password', '64');
    const msg = h('p', { class: 'msg', role: 'alert' });
    const btn = h('button', { class: 'btn primary', type: 'submit', text: '관리자 비밀번호 정하기' });
    const say = (t, el) => { msg.textContent = t; if (el) el.focus(); };
    return h('div', { class: 'card' },
      h('h1', { tabindex: '-1', text: '관리자 비밀번호 정하기' }),
      h('p', { text: '처음 한 번만 합니다. 구글 Apps Script에서 setup을 실행했을 때 ‘실행 로그’에 나온 설정 코드와, 앞으로 쓸 관리자 비밀번호를 넣어 주세요.' }),
      h('form', {
        novalidate: true,
        onsubmit: async ev => {
          ev.preventDefault();
          if (code.value.replace(/[^A-Za-z0-9]/g, '').length !== 8) return say('설정 코드 8글자를 넣어 주세요.', code);
          if (pw.value.length < 8 || pw.value.length > 64) return say('관리자 비밀번호는 8자 이상으로 정해 주세요.', pw);
          if (pw.value !== pw2.value) return say('두 비밀번호가 서로 다릅니다.', pw2);
          btn.disabled = true; msg.textContent = '';
          try {
            const r = await api({ a: 'setup', code: code.value, pw: pw.value }, true);
            setAdmin(r.token);
            st.cfg = null;
            toast('관리자 비밀번호를 정했습니다.');
            render();
          } catch (e) { say(errText(e)); } finally { btn.disabled = false; }
        }
      },
      field('설정 코드', code),
      field('새 관리자 비밀번호', pw, '8자 이상. 다른 곳에 쓰지 않는 비밀번호로 정해 주세요.'),
      field('새 비밀번호 한 번 더', pw2),
      msg, h('div', { class: 'actions' }, btn)));
  }

  function adminPanel() {
    const mod = h('input', { type: 'checkbox', disabled: true });
    const modMsg = h('p', { class: 'msg', role: 'alert' });
    // 비밀글 설정: 게시판마다 하나씩 고릅니다.
    const privMsg = h('p', { class: 'msg', role: 'alert' });
    const privSel = {};
    const privRows = Object.keys(BOARDS).filter(b => b === 'qna' || b === 'review').map(b => {
      const sel = h('select', { id: 'priv-' + b, disabled: true }, Object.keys(PRIV).map(k => h('option', { value: k, text: PRIV[k] })));
      sel.value = privOf(b);
      privSel[b] = sel;
      sel.addEventListener('change', async () => {
        if (!st.admin) { location.hash = '#admin'; return; }
        const before = privOf(b);
        sel.disabled = true; privMsg.textContent = '';
        try {
          const r = await api({ a: 'admin', op: 'priv', board: b, mode: sel.value, token: st.admin.token }, true);
          if (st.cfg) st.cfg.priv = r.priv;
          sel.value = r.priv[b];
          toast(BOARDS[b].name + ' 비밀글 설정: ' + PRIV[r.priv[b]]);
        } catch (e) { sel.value = before; privMsg.textContent = errText(e); } finally { sel.disabled = false; }
      });
      return [h('label', { for: 'priv-' + b, text: BOARDS[b].name }), sel];
    });
    api({ a: 'admin', op: 'state', token: st.admin.token }, true)
      .then(r => {
        mod.checked = !!r.moderate; mod.disabled = false;
        if (!r.priv) { privMsg.textContent = '게시판 서버를 새 버전으로 바꾸면 쓸 수 있습니다.'; return; }
        if (st.cfg) st.cfg.priv = r.priv;
        for (const b in privSel) { privSel[b].value = r.priv[b]; privSel[b].disabled = false; }
      })
      .catch(e => { modMsg.textContent = errText(e); });
    mod.addEventListener('change', async () => {
      if (!st.admin) { location.hash = '#admin'; return; }
      mod.disabled = true; modMsg.textContent = '';
      try {
        const r = await api({ a: 'admin', op: 'moderate', on: mod.checked, token: st.admin.token }, true);
        mod.checked = !!r.moderate;
        toast(r.moderate ? '이제 새 글은 확인한 뒤에 공개됩니다.' : '이제 새 글이 바로 공개됩니다.');
      } catch (e) { mod.checked = !mod.checked; modMsg.textContent = errText(e); } finally { mod.disabled = false; }
    });

    const cur = pwInput('current-password', '64');
    const nw = pwInput('new-password', '64');
    const nw2 = pwInput('new-password', '64');
    const pwMsg = h('p', { class: 'msg', role: 'alert' });
    const pwBtn = h('button', { class: 'btn', type: 'submit', text: '비밀번호 바꾸기' });

    return h('div', {},
      h('div', { class: 'card' },
        h('h1', { tabindex: '-1', text: '관리자' }),
        h('p', { text: '관리자로 들어와 있습니다. 목록에 비밀글과 숨긴 글도 보이고, 글을 열면 아래쪽에 답변·숨기기·비밀글·지우기 도구가 나옵니다.' }),
        h('p', { text: '이 로그인은 이 창(탭)을 닫거나 12시간이 지나면 풀립니다.' }),
        h('div', { class: 'actions' },
          h('a', { class: 'btn primary', href: '#qna', text: '질문 보기' }),
          h('a', { class: 'btn', href: '#review', text: '후기 보기' }),
          h('a', { class: 'btn', href: '#notice', text: '공지 쓰기' }),
          h('button', { class: 'btn', type: 'button', text: '나가기', onclick: () => { dropAdmin(); toast('관리자에서 나왔습니다.'); location.hash = '#qna'; } }))),
      h('div', { class: 'card' },
        h('h2', { text: '새 글 공개' }),
        h('label', { class: 'check' }, mod, h('span', { text: '새 글은 제가 확인한 뒤에 공개하기 (광고 글이 많아질 때 켜 두세요)' })),
        modMsg),
      h('div', { class: 'card' },
        h('h2', { text: '비밀글 설정' }),
        h('p', { text: '비밀글은 글쓴이(글 비밀번호)와 관리자만 볼 수 있습니다. 목록에는 🔒 표시와 이름만 나옵니다.' }),
        h('div', { class: 'privrow' }, privRows),
        h('p', { class: 'hint', text: '‘글쓴이가 고름’은 글쓰기 화면에 ‘비밀글로 쓰기’ 칸이 나옵니다. ‘모든 글을 비밀글로’는 새 글이 모두 비밀글이 됩니다. 이미 올라온 글은 그대로이니, 글마다 바꾸려면 글을 열고 관리자 도구의 ‘비밀글로 바꾸기’를 누르세요.' }),
        privMsg),
      h('div', { class: 'card' },
        h('h2', { text: '관리자 비밀번호 바꾸기' }),
        h('form', {
          novalidate: true,
          onsubmit: async ev => {
            ev.preventDefault();
            pwMsg.textContent = '';
            if (!cur.value) { pwMsg.textContent = '지금 비밀번호를 넣어 주세요.'; cur.focus(); return; }
            if (nw.value.length < 8) { pwMsg.textContent = '새 비밀번호는 8자 이상으로 정해 주세요.'; nw.focus(); return; }
            if (nw.value !== nw2.value) { pwMsg.textContent = '두 새 비밀번호가 서로 다릅니다.'; nw2.focus(); return; }
            if (!st.admin) { location.hash = '#admin'; return; }
            pwBtn.disabled = true;
            try {
              const r = await api({ a: 'admin', op: 'setpw', current: cur.value, next: nw.value, token: st.admin.token }, true);
              setAdmin(r.token);
              cur.value = nw.value = nw2.value = '';
              toast('관리자 비밀번호를 바꿨습니다.');
            } catch (e) { pwMsg.textContent = errText(e); } finally { pwBtn.disabled = false; }
          }
        }, field('지금 비밀번호', cur), field('새 비밀번호', nw, '8자 이상'), field('새 비밀번호 한 번 더', nw2), pwMsg, h('div', { class: 'actions' }, pwBtn))));
  }

  async function showNotice(view, id, alive) {
    paintNav(null, false);
    if (!st.admin) { location.replace('#admin'); return; }
    setTitle(id ? '공지 고치기' : '공지 쓰기');
    let p = null;
    if (id) {
      const box = h('div', { 'aria-busy': 'true' }, loading());
      view.append(box);
      try { p = (await api({ a: 'admin', op: 'get', id, token: st.admin.token }, true)).post; } catch (e) {
        if (!alive()) return;
        box.removeAttribute('aria-busy');
        box.replaceChildren(errorBox(e));
        return;
      }
      if (!alive()) return;
      box.remove();
    }
    const appSel = h('select', {}, h('option', { value: 'all', text: '모든 앱' }), APPS.map(a => h('option', { value: a.id, text: a.name })));
    appSel.value = p ? p.app : (st.app || 'all');
    const title = h('input', { type: 'text', maxlength: '80' });
    title.value = p ? p.title : '';
    const content = h('textarea', { maxlength: '4000', rows: '8' });
    content.value = p ? p.content : '';
    const msg = h('p', { class: 'msg', role: 'alert' });
    const btn = h('button', { class: 'btn primary', type: 'submit', text: id ? '공지 고치기' : '공지 올리기' });
    view.append(h('form', {
      class: 'write', novalidate: true,
      onsubmit: async ev => {
        ev.preventDefault();
        const t = title.value.trim(), c = content.value.trim();
        if (t.length < 2 || t.length > 80) { msg.textContent = FIELD.title; title.focus(); return; }
        if (c.length < 5 || c.length > 4000) { msg.textContent = FIELD.content; content.focus(); return; }
        if (!st.admin) { location.hash = '#admin'; return; }
        btn.disabled = true; msg.textContent = '';
        try {
          const r = await api({ a: 'admin', op: 'notice', id: id || undefined, app: appSel.value, title: t, content: c, token: st.admin.token }, true);
          toast(id ? '공지를 고쳤습니다.' : '공지를 올렸습니다.');
          location.hash = '#post/' + r.id;
        } catch (e) { msg.textContent = errText(e); } finally { btn.disabled = false; }
      }
    },
    h('h1', { tabindex: '-1', text: id ? '공지 고치기' : '공지 쓰기' }),
    h('p', { class: 'lead', text: '공지는 질문과 후기 목록 맨 위에 보입니다(가장 새 공지 5개까지).' }),
    field('어느 앱의 공지인가요?', appSel), field('제목', title), field('내용', content),
    msg, h('div', { class: 'actions' }, btn, h('a', { class: 'btn', href: id ? '#post/' + id : '#qna', text: '그만두기' }))));
  }

  /* ───────────── 작은 도구 ───────────── */

  function field(label, control, hint) {
    const tag = /^(INPUT|SELECT|TEXTAREA)$/.test(control.tagName) ? 'label' : 'div';
    return h(tag, { class: 'field' }, h('span', { class: 'lbl', text: label }), control, hint ? h('small', { text: hint }) : null);
  }

  function pwInput(ac, max, aria) {
    return h('input', { type: 'password', autocomplete: ac, maxlength: max, 'aria-label': aria, placeholder: aria });
  }

  function loading() {
    return [h('p', { class: 'vh', text: '불러오는 중입니다.' }), h('div', { class: 'skel' }), h('div', { class: 'skel' }), h('div', { class: 'skel' })];
  }

  function errorBox(e) {
    const retry = !['not_found', 'not_ready'].includes(e && e.code);
    return h('div', { class: 'error', role: 'alert' },
      h('p', { text: errText(e) }),
      retry ? h('button', { class: 'btn', type: 'button', text: '다시 해 보기', onclick: () => render() }) : null);
  }

  function errText(e) {
    const code = e && e.code;
    if (code === 'bad_input' && FIELD[e.field]) return FIELD[e.field];
    return ERR[code] || ERR.server;
  }

  function appName(id) {
    if (id === 'all') return '모든 앱';
    const a = APPS.find(x => x.id === id);
    return a ? a.name : String(id || '');
  }

  function stars(n) {
    return h('span', { class: 'stars', role: 'img', 'aria-label': '별 ' + n + '개' }, '★'.repeat(n) + '☆'.repeat(5 - n));
  }

  function time(ts) {
    return h('time', { datetime: new Date(ts).toISOString(), text: fmtFull(ts) });
  }

  function fmtDay(ts) {
    const d = new Date(ts), now = new Date(), diff = now - d;
    if (diff < 60e3) return '방금';
    if (diff < 3600e3) return Math.floor(diff / 60e3) + '분 전';
    if (d.toDateString() === now.toDateString()) return Math.floor(diff / 3600e3) + '시간 전';
    return (d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '년 ') + (d.getMonth() + 1) + '월 ' + d.getDate() + '일';
  }

  function fmtFull(ts) {
    const d = new Date(ts), hr = d.getHours();
    return d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일 ' + (hr < 12 ? '오전 ' : '오후 ') + ((hr % 12) || 12) + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function toast(t) {
    const el = $('#toast');
    el.textContent = t;
    el.classList.add('on');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove('on'), 3500);
  }

  paintChips();
  paintAdminBar();
  window.addEventListener('hashchange', () => render());
  render();
})();
