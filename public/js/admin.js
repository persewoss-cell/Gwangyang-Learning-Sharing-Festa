// 관리자 화면
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'festa-admin-token';
  const REFRESH_MS = 8000;

  let participants = [];
  let filter = 'all';
  let categoryFilter = '';
  let searchText = '';
  let currentTab = 'list';
  let refreshTimer = null;

  // ── 공통 ────────────────────────────────────────────
  function getToken() {
    try {
      const raw = localStorage.getItem(TOKEN_KEY);
      if (!raw) return null;
      const { token, expiresAt } = JSON.parse(raw);
      return expiresAt > Date.now() ? token : null;
    } catch {
      return null;
    }
  }

  function setToken(data) {
    if (data) localStorage.setItem(TOKEN_KEY, JSON.stringify(data));
    else localStorage.removeItem(TOKEN_KEY);
  }

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}), Authorization: `Bearer ${getToken() || ''}` };
    if (options.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(options.json);
    }
    const res = await fetch(`/api/admin${path}`, { ...options, headers, cache: 'no-store' });
    if (res.status === 401 && path !== '/login') {
      logout();
      throw new Error('로그인이 만료되었습니다. 다시 로그인해 주세요.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `요청 실패 (${res.status})`);
      err.data = data;
      throw err;
    }
    return data;
  }

  let toastTimer = null;
  function toast(msg, isError) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.toggle('error', Boolean(isError));
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), isError ? 4500 : 2500);
  }

  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'className') node.className = v;
      else if (k === 'text') node.textContent = v; // 항상 textContent — XSS 방지
      else if (k === 'onClick') node.addEventListener('click', v);
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else node.setAttribute(k, v);
    }
    for (const c of [].concat(children)) if (c) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return node;
  }

  function fmtTime(iso) {
    return new Date(iso).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  const GIVEN_BY = { participant: '참가자 화면', admin: '관리자 화면' };

  // ── 로그인 ──────────────────────────────────────────
  function showApp(loggedIn) {
    $('loginView').classList.toggle('hidden', loggedIn);
    $('appView').classList.toggle('hidden', !loggedIn);
    if (loggedIn) {
      refreshAll();
      startAutoRefresh();
    } else {
      stopAutoRefresh();
    }
  }

  function logout() {
    setToken(null);
    showApp(false);
  }

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('loginError').classList.add('hidden');
    try {
      const data = await api('/login', { method: 'POST', json: { password: $('password').value } });
      setToken(data);
      $('password').value = '';
      showApp(true);
    } catch (err) {
      $('loginError').textContent = err.message;
      $('loginError').classList.remove('hidden');
    }
  });

  $('logout').addEventListener('click', logout);

  // ── 탭 ─────────────────────────────────────────────
  document.querySelectorAll('.tab').forEach((btn) =>
    btn.addEventListener('click', () => {
      currentTab = btn.dataset.tab;
      document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('hidden', p.id !== `tab-${currentTab}`));
      if (currentTab === 'gift') refreshAll();
      if (currentTab === 'settings') loadSettings();
    })
  );

  // ── 요약 ───────────────────────────────────────────
  async function loadSummary() {
    const s = await api('/summary');
    $('sParticipants').textContent = s.participants;
    $('sGifted').textContent = s.gifted;
    $('sNotGifted').textContent = s.notGifted;
    $('sStock').textContent = s.giftStock;
    $('stockNow').textContent = s.giftStock;
    $('stockSub').textContent = `지급 완료 ${s.gifted}개 · 처음 개수로 치면 ${s.gifted + s.giftStock}개`;
    document.querySelector('.stat-stock').classList.toggle('empty', s.giftStock === 0);
  }

  // ── 참여 목록 ───────────────────────────────────────
  $('filters').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    filter = chip.dataset.filter;
    document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
    renderList();
  });

  $('categoryFilter').addEventListener('change', (e) => {
    categoryFilter = e.target.value;
    renderList();
  });

  $('search').addEventListener('input', (e) => {
    searchText = e.target.value.trim().toLowerCase();
    renderList();
  });

  // 유형 목록은 참여 화면과 같은 /api/status 에서 가져옴
  async function loadCategories() {
    try {
      const s = await (await fetch('/api/status', { cache: 'no-store' })).json();
      const select = $('categoryFilter');
      for (const g of s.categoryGroups || []) {
        const og = el('optgroup', { label: g.label });
        for (const c of g.items) {
          og.appendChild(el('option', { value: c.key, text: `${c.emoji} ${c.label}`, dataset: { label: `${c.emoji} ${c.label}` } }));
        }
        select.appendChild(og);
      }
      if (participants.length) renderList();
    } catch {
      /* 거르기 없이도 사용 가능 */
    }
  }

  function matchesCategory(p, key) {
    if (!key) return true;
    if (key === '@question') return Boolean(p.category && p.category.isQuestion);
    return Boolean(p.category && p.category.key === key);
  }

  function matchesStatus(p, f) {
    if (f === 'all') return true;
    if (f === 'hidden') return p.hidden;
    if (f === 'gifted') return Boolean(p.giftedAt);
    if (f === 'notGifted') return !p.giftedAt;
    return true;
  }

  function matches(p) {
    if (!matchesCategory(p, categoryFilter)) return false;
    if (searchText) {
      const hay = `${p.affiliation} ${p.position} ${p.name} ${p.author} ${p.content}`.toLowerCase();
      if (!hay.includes(searchText)) return false;
    }
    return matchesStatus(p, filter);
  }

  function whoBlock(p) {
    return el('div', { className: 'p-who' }, [
      el('span', { className: 'p-nick', text: p.name || p.author }),
      p.position ? el('span', { className: 'p-pos', text: p.position }) : null,
      p.affiliation ? el('span', { className: 'p-aff', text: p.affiliation }) : null,
    ]);
  }

  function renderCard(p) {
    const giftBadge = p.giftedAt
      ? el('span', { className: 'badge badge-sent', text: `🎁 지급 완료 ${fmtTime(p.giftedAt)}` })
      : el('span', { className: 'badge', text: '미지급' });
    const badges = [giftBadge];
    if (p.giftedAt && p.giftedBy) badges.push(el('span', { className: 'muted small', text: `(${GIVEN_BY[p.giftedBy] || p.giftedBy})` }));
    if (p.hidden) badges.push(el('span', { className: 'badge badge-hidden', text: '숨김' }));

    const actions = [];
    if (p.giftedAt) {
      actions.push(el('button', { className: 'btn btn-small', text: '지급 취소', onClick: () => ungift(p) }));
    } else {
      actions.push(el('button', { className: 'btn btn-primary', text: '🎁 지급 처리', onClick: () => gift(p) }));
    }
    actions.push(el('button', { className: 'btn btn-small', text: p.hidden ? '보이기' : '숨기기', onClick: () => toggleHidden(p) }));

    return el('article', { className: `p-card${p.hidden ? ' is-hidden' : ''}${p.giftedAt ? ' is-gifted' : ''}` }, [
      el('div', { className: 'p-head' }, [whoBlock(p), el('span', { className: 'p-time', text: fmtTime(p.createdAt) })]),
      p.category
        ? el('span', {
            className: `p-cat${p.category.isQuestion ? ' is-question' : ''}${p.category.theme === 'hanji' ? ' is-hanji' : ''}`,
            text: `${p.category.emoji} ${p.category.label}`,
          })
        : null,
      el('p', { className: 'p-content', text: p.content }),
      el('div', { className: 'p-meta' }, badges),
      el('div', { className: 'p-actions' }, actions),
    ]);
  }

  function renderList() {
    document.querySelectorAll('.chip').forEach((chip) => {
      const label = chip.textContent.replace(/\s*\d+$/, '');
      chip.textContent = `${label} ${participants.filter((p) => matchesStatus(p, chip.dataset.filter)).length}`;
    });

    // 유형별 개수 표시 (예: ❓ 2030 수업 궁금해요 (3))
    for (const opt of $('categoryFilter').options) {
      if (!opt.value) continue;
      const n = participants.filter((p) => matchesCategory(p, opt.value)).length;
      const base = opt.value === '@question' ? '❓ 질문만 모아 보기' : opt.dataset.label;
      opt.textContent = `${base} (${n})`;
    }

    const visible = participants.filter(matches);
    $('list').replaceChildren(...visible.map(renderCard));
    $('listEmpty').classList.toggle('hidden', visible.length > 0);
    renderGiftList();
  }

  // 기념품 탭의 지급 내역 (최근 지급 순)
  function renderGiftList() {
    const given = participants.filter((p) => p.giftedAt).sort((a, b) => new Date(b.giftedAt) - new Date(a.giftedAt));
    $('giftCount').textContent = `${given.length}명`;
    if (!given.length) {
      $('giftList').replaceChildren(el('p', { className: 'muted', text: '아직 지급한 기념품이 없습니다.' }));
      return;
    }
    $('giftList').replaceChildren(
      ...given.map((p) =>
        el('div', { className: 'gift-row' }, [
          el('span', { className: 'gift-row-time', text: fmtTime(p.giftedAt) }),
          el('span', { className: 'gift-row-who', text: p.author }),
          el('span', { className: 'muted small', text: GIVEN_BY[p.giftedBy] || '' }),
        ])
      )
    );
  }

  async function loadParticipants() {
    const data = await api('/participants');
    participants = data.participants;
    renderList();
  }

  async function refreshAll() {
    try {
      await Promise.all([loadSummary(), loadParticipants()]);
    } catch (err) {
      toast(err.message, true);
    }
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    refreshTimer = setInterval(() => {
      if (document.hidden || currentTab === 'settings') return;
      // 개수를 입력하는 중에는 화면을 다시 그리지 않음
      if (document.activeElement && ['stockInput', 'search'].includes(document.activeElement.id)) return;
      refreshAll();
    }, REFRESH_MS);
  }

  function stopAutoRefresh() {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && getToken()) refreshAll();
  });

  // ── 지급 / 취소 / 숨김 ───────────────────────────────
  async function gift(p) {
    if (!confirm(`${p.author} 님에게 기념품을 지급할까요?`)) return;
    try {
      const r = await api(`/participants/${p.id}/gift`, { method: 'POST' });
      toast(`지급 완료 · 남은 기념품 ${r.giftStock}개`);
    } catch (err) {
      toast(err.message, true);
    }
    refreshAll();
  }

  async function ungift(p) {
    if (!confirm(`${p.author} 님의 기념품 지급을 취소할까요?\n남은 기념품이 1개 늘어납니다.`)) return;
    try {
      const r = await api(`/participants/${p.id}/ungift`, { method: 'POST' });
      toast(`지급을 취소했습니다 · 남은 기념품 ${r.giftStock}개`);
    } catch (err) {
      toast(err.message, true);
    }
    refreshAll();
  }

  async function toggleHidden(p) {
    try {
      await api(`/participants/${p.id}/hidden`, { method: 'POST', json: { hidden: !p.hidden } });
      toast(p.hidden ? '게시판에 다시 보입니다.' : '게시판에서 숨겼습니다.');
    } catch (err) {
      toast(err.message, true);
    }
    refreshAll();
  }

  // ── 기념품 개수 ─────────────────────────────────────
  async function updateStock(body, okMsg) {
    try {
      const r = await api('/gift', { method: 'PUT', json: body });
      toast(`${okMsg} · 남은 기념품 ${r.giftStock}개`);
    } catch (err) {
      toast(err.message, true);
    }
    refreshAll();
  }

  document.querySelectorAll('.stock-quick [data-delta]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const delta = Number(btn.dataset.delta);
      updateStock({ delta }, delta > 0 ? `${delta}개 추가` : `${-delta}개 뺌`);
    })
  );

  $('stockSave').addEventListener('click', () => {
    const v = $('stockInput').value.trim();
    if (!/^\d+$/.test(v)) return toast('0 이상의 숫자로 입력해 주세요.', true);
    $('stockInput').value = '';
    $('stockInput').blur();
    return updateStock({ stock: Number(v) }, '저장했습니다');
  });

  // ── 설정 ───────────────────────────────────────────
  async function loadSettings() {
    try {
      const { settings } = await api('/settings');
      $('acceptingOpen').checked = settings.acceptingOpen;
    } catch (err) {
      toast(err.message, true);
    }
  }

  $('saveSettings').addEventListener('click', async () => {
    try {
      await api('/settings', { method: 'PUT', json: { acceptingOpen: $('acceptingOpen').checked } });
      toast('설정을 저장했습니다.');
    } catch (err) {
      toast(err.message, true);
    }
  });

  // 질문·소감 CSV 내려받기 (이름 가림)
  $('exportCsv').addEventListener('click', async () => {
    try {
      const res = await fetch('/api/admin/export.csv', { headers: { Authorization: `Bearer ${getToken()}` } });
      if (res.status === 401) return logout();
      if (!res.ok) throw new Error('내려받지 못했습니다.');
      const url = URL.createObjectURL(await res.blob());
      const a = el('a', { href: url, download: `배움나눔페스타_질문소감_${new Date().toISOString().slice(0, 10)}.csv` });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast('CSV 파일을 내려받았습니다.');
    } catch (err) {
      toast(err.message, true);
    }
    return undefined;
  });

  // 2단계 확인: confirm → 확인 문구 직접 입력
  $('wipe').addEventListener('click', async () => {
    if (!confirm('정말 모든 참여자 데이터(소속·직위·이름·글)를 삭제할까요?\n이 작업은 되돌릴 수 없습니다.')) return;
    const typed = prompt('한 번 더 확인합니다. 아래 칸에 "전체삭제" 라고 입력하세요.');
    if (typed === null) return;
    if (typed.trim() !== '전체삭제') return toast('확인 문구가 일치하지 않아 취소했습니다.', true);
    try {
      const r = await api('/wipe', { method: 'POST', json: { confirm: '전체삭제' } });
      toast(`삭제 완료: 참여자 ${r.deleted.participants}명`);
      refreshAll();
    } catch (err) {
      toast(err.message, true);
    }
    return undefined;
  });

  // 시작
  loadCategories();
  showApp(Boolean(getToken()));
})();
