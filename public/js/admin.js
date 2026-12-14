// 관리자 화면
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'festa-admin-token';
  const REFRESH_MS = 8000;
  const STATUS_LABEL = { none: '미발송', pending: '발송 대기', sent: '발송 완료', failed: '발송 실패' };

  let participants = [];
  let filter = 'all';
  let categoryFilter = '';
  let searchText = '';
  let categoryOptions = []; // [{key, emoji, label}]
  let currentTab = 'list';
  let settings = null;
  let sheetParticipantId = null;
  let refreshTimer = null;
  const revealedPhones = new Map(); // id -> 전체 번호 (화면에서만 보관)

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
    const d = new Date(iso);
    return d.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  // iPadOS 사파리는 User-Agent 가 Mac 으로 나와 서버가 안드로이드 형식으로 만들 수 있어 보정
  function fixSmsUrlForIpad(url) {
    const isIpadOS = /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
    return isIpadOS ? url.replace('?body=', '&body=') : url;
  }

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
    revealedPhones.clear();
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
      if (currentTab === 'coupons') loadCoupons();
      if (currentTab === 'settings') loadSettings();
    })
  );

  // ── 요약 ───────────────────────────────────────────
  async function loadSummary() {
    const s = await api('/summary');
    $('sParticipants').textContent = s.participants;
    $('sAvailable').textContent = s.coupons.available;
    $('sPending').textContent = s.sms.pending;
    $('sSent').textContent = s.sms.sent;
    $('couponCounts').textContent = `남음 ${s.coupons.available} · 배정 ${s.coupons.assigned} · 폐기 ${s.coupons.void}`;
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

  // 유형 목록은 참여 화면과 같은 /api/status 에서 가져옴
  async function loadCategories() {
    try {
      const s = await (await fetch('/api/status', { cache: 'no-store' })).json();
      const select = $('categoryFilter');
      for (const g of s.categoryGroups || []) {
        const og = el('optgroup', { label: g.label });
        for (const c of g.items) {
          categoryOptions.push(c);
          og.appendChild(el('option', { value: c.key, text: `${c.emoji} ${c.label}`, dataset: { label: `${c.emoji} ${c.label}` } }));
        }
        select.appendChild(og);
      }
      if (participants.length) renderList();
    } catch {
      /* 거르기 없이도 사용 가능 */
    }
  }

  $('search').addEventListener('input', (e) => {
    searchText = e.target.value.trim().toLowerCase();
    renderList();
  });

  function matchesCategory(p, key) {
    if (!key) return true;
    if (key === '@question') return Boolean(p.category && p.category.isQuestion);
    return Boolean(p.category && p.category.key === key);
  }

  function matches(p) {
    if (!matchesCategory(p, categoryFilter)) return false;
    if (searchText) {
      const hay = `${p.affiliation} ${p.position} ${p.name} ${p.author} ${p.content}`.toLowerCase();
      if (!hay.includes(searchText)) return false;
    }
    if (filter === 'all') return true;
    if (filter === 'hidden') return p.hidden;
    return p.smsStatus === filter;
  }

  function renderCard(p) {
    const phoneText = revealedPhones.get(p.id) || p.phoneMasked;
    const phoneSpan = el('span', { className: 'p-phone', text: `📞 ${phoneText}` });
    const toggleBtn = el('button', {
      className: 'link-btn',
      text: revealedPhones.has(p.id) ? '가리기' : '번호 보기',
      onClick: async () => {
        if (revealedPhones.has(p.id)) revealedPhones.delete(p.id);
        else {
          try {
            const { phone } = await api(`/participants/${p.id}/phone`);
            revealedPhones.set(p.id, phone);
          } catch (err) {
            return toast(err.message, true);
          }
        }
        return renderList();
      },
    });

    const badges = [el('span', { className: `badge badge-${p.smsStatus}`, text: STATUS_LABEL[p.smsStatus] })];
    if (p.hidden) badges.push(el('span', { className: 'badge badge-hidden', text: '숨김' }));

    const actions = [];
    const sendLabel =
      p.smsStatus === 'none' ? '📩 문자 보내기' : p.smsStatus === 'sent' ? '📩 문자 다시 열기' : '📩 문자 보내기 (재시도)';
    actions.push(el('button', { className: 'btn btn-primary', text: sendLabel, onClick: () => sendSms(p) }));
    if (p.coupon && p.smsStatus !== 'sent') {
      actions.push(el('button', { className: 'btn btn-small btn-ok', text: '발송 완료', onClick: () => markStatus(p.id, 'sent') }));
    }
    if (p.coupon && p.smsStatus === 'pending') {
      actions.push(el('button', { className: 'btn btn-small', text: '실패', onClick: () => markStatus(p.id, 'failed') }));
    }
    if (p.coupon) {
      actions.push(el('button', { className: 'btn btn-small', text: '재배정', onClick: () => reassign(p) }));
    }
    actions.push(
      el('button', {
        className: 'btn btn-small',
        text: p.hidden ? '보이기' : '숨기기',
        onClick: () => toggleHidden(p),
      })
    );

    const card = el('article', { className: `p-card${p.hidden ? ' is-hidden' : ''}` }, [
      el('div', { className: 'p-head' }, [
        el('div', { className: 'p-who' }, [
          el('span', { className: 'p-nick', text: p.name || p.author }),
          p.position ? el('span', { className: 'p-pos', text: p.position }) : null,
          p.affiliation ? el('span', { className: 'p-aff', text: p.affiliation }) : null,
        ]),
        el('span', { className: 'p-time', text: fmtTime(p.createdAt) }),
      ]),
      p.category
        ? el('span', {
            className: `p-cat${p.category.isQuestion ? ' is-question' : ''}`,
            text: `${p.category.emoji} ${p.category.label}`,
          })
        : null,
      el('p', { className: 'p-content', text: p.content }),
    ]);
    card.appendChild(
      el('div', { className: 'p-meta' }, [
        phoneSpan,
        toggleBtn,
        ...badges,
        p.coupon ? el('span', { className: 'coupon-code', text: p.coupon.code }) : null,
      ])
    );
    card.appendChild(el('div', { className: 'p-actions' }, actions));
    return card;
  }

  function renderList() {
    const counts = { all: participants.length, none: 0, pending: 0, sent: 0, failed: 0, hidden: 0 };
    for (const p of participants) {
      counts[p.smsStatus] += 1;
      if (p.hidden) counts.hidden += 1;
    }
    document.querySelectorAll('.chip').forEach((chip) => {
      const label = chip.textContent.replace(/\s*\d+$/, '');
      chip.textContent = `${label} ${counts[chip.dataset.filter]}`;
    });

    // 유형별 개수 표시 (예: ❓ 2030 수업 궁금해요 (3))
    for (const opt of $('categoryFilter').options) {
      if (!opt.value) continue;
      const n = participants.filter((p) => matchesCategory(p, opt.value)).length;
      const base = opt.value === '@question' ? '❓ 질문만 모아 보기' : opt.dataset.label;
      opt.textContent = `${base} (${n})`;
    }

    const visible = participants.filter(matches);
    const list = $('list');
    list.replaceChildren(...visible.map(renderCard));
    $('listEmpty').classList.toggle('hidden', visible.length > 0);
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
      // 문자 시트가 열려 있거나 탭이 숨겨져 있으면 건너뜀
      if (document.hidden || sheetParticipantId) return;
      loadSummary().catch(() => {});
      if (currentTab === 'list') loadParticipants().catch(() => {});
    }, REFRESH_MS);
  }

  function stopAutoRefresh() {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && getToken()) refreshAll();
  });

  // ── 문자 보내기 ─────────────────────────────────────
  function openSheet(p, sms) {
    sheetParticipantId = p.id;
    $('sheetPhone').textContent = sms.phone;
    $('sheetNick').textContent = p.author;
    $('sheetBody').textContent = sms.body;
    $('sheetLink').href = fixSmsUrlForIpad(sms.url);
    $('sheet').classList.remove('hidden');
  }

  function closeSheet() {
    sheetParticipantId = null;
    $('sheet').classList.add('hidden');
    refreshAll();
  }

  async function sendSms(p) {
    if (p.smsStatus === 'sent' && !confirm('이미 발송 완료된 참여자입니다. 같은 쿠폰으로 문자를 다시 열까요?')) return;
    try {
      const data = await api(`/participants/${p.id}/send`, { method: 'POST' });
      openSheet(data.participant, data.sms);
      // 버튼을 누른 직후이므로 바로 문자앱을 엽니다. (막히면 시트의 [문자앱 열기]를 누르면 됨)
      window.location.href = fixSmsUrlForIpad(data.sms.url);
    } catch (err) {
      toast(err.message, true);
      refreshAll();
    }
  }

  async function reassign(p) {
    const msg =
      '현재 쿠폰을 폐기하고 새 쿠폰을 배정할까요?\n(쿠폰 번호가 잘못됐거나 사용할 수 없을 때만 사용하세요. 폐기된 쿠폰은 재고로 돌아가지 않습니다.)';
    if (!confirm(msg)) return;
    try {
      const data = await api(`/participants/${p.id}/reassign`, { method: 'POST' });
      openSheet(data.participant, data.sms);
      toast('새 쿠폰을 배정했습니다.');
    } catch (err) {
      toast(err.message, true);
      refreshAll();
    }
  }

  async function markStatus(id, status) {
    try {
      await api(`/participants/${id}/${status}`, { method: 'POST' });
      toast(status === 'sent' ? '발송 완료로 표시했습니다.' : '발송 실패로 표시했습니다.');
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

  $('sheetSent').addEventListener('click', async () => {
    const id = sheetParticipantId;
    sheetParticipantId = null;
    $('sheet').classList.add('hidden');
    await markStatus(id, 'sent');
  });
  $('sheetFailed').addEventListener('click', async () => {
    const id = sheetParticipantId;
    sheetParticipantId = null;
    $('sheet').classList.add('hidden');
    await markStatus(id, 'failed');
  });
  $('sheetClose').addEventListener('click', closeSheet);
  $('sheetCopy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('sheetBody').textContent);
      toast('문자 내용을 복사했습니다.');
    } catch {
      toast('복사하지 못했습니다. 길게 눌러 직접 복사해 주세요.', true);
    }
  });

  // ── 쿠폰 ───────────────────────────────────────────
  const COUPON_STATUS = { available: '재고', assigned: '배정', void: '폐기' };

  async function loadCoupons() {
    try {
      const [{ coupons }] = await Promise.all([api('/coupons'), loadSummary()]);
      const list = $('couponList');
      if (!coupons.length) {
        list.replaceChildren(el('p', { className: 'muted', text: '등록된 쿠폰이 없습니다.' }));
        return;
      }
      list.replaceChildren(
        ...coupons.map((c) =>
          el('div', { className: 'coupon-row' }, [
            el('span', {
              className: `badge ${c.status === 'available' ? 'badge-sent' : c.status === 'void' ? 'badge-failed' : 'badge-pending'}`,
              text: COUPON_STATUS[c.status],
            }),
            el('span', { className: 'coupon-code', text: c.code }),
            c.assignedTo ? el('span', { className: 'muted small', text: c.assignedTo }) : null,
            c.status === 'available'
              ? el('button', {
                  className: 'link-btn',
                  text: '삭제',
                  onClick: async () => {
                    if (!confirm(`쿠폰 "${c.code}" 을(를) 삭제할까요?`)) return;
                    try {
                      await api(`/coupons/${c.id}`, { method: 'DELETE' });
                      loadCoupons();
                    } catch (err) {
                      toast(err.message, true);
                    }
                  },
                })
              : null,
          ])
        )
      );
    } catch (err) {
      toast(err.message, true);
    }
  }

  $('couponAdd').addEventListener('click', async () => {
    const text = $('couponText').value;
    if (!text.trim()) return toast('쿠폰을 붙여넣어 주세요.', true);
    try {
      const r = await api('/coupons', { method: 'POST', json: { text } });
      $('couponText').value = '';
      toast(`${r.inserted}개 등록 (중복·빈 줄 ${r.skippedDuplicates}개 제외) · 재고 ${r.available}개`);
      loadCoupons();
    } catch (err) {
      toast(err.message, true);
    }
    return undefined;
  });

  // ── 설정 ───────────────────────────────────────────
  function updatePreview() {
    $('smsPreview').textContent = $('smsTemplate').value.split('{coupon}').join('1234-5678-9012');
  }
  $('smsTemplate').addEventListener('input', updatePreview);

  async function loadSettings() {
    try {
      ({ settings } = await api('/settings'));
      $('smsTemplate').value = settings.smsTemplate;
      $('acceptingOpen').checked = settings.acceptingOpen;
      $('soldOutMode').value = settings.soldOutMode;
      updatePreview();
    } catch (err) {
      toast(err.message, true);
    }
  }

  $('saveSettings').addEventListener('click', async () => {
    try {
      ({ settings } = await api('/settings', {
        method: 'PUT',
        json: {
          smsTemplate: $('smsTemplate').value,
          acceptingOpen: $('acceptingOpen').checked,
          soldOutMode: $('soldOutMode').value,
        },
      }));
      toast('설정을 저장했습니다.');
    } catch (err) {
      toast(err.message, true);
    }
  });

  // 질문·소감 CSV 내려받기 (전화번호 제외, 이름 가림)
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
    const includeCoupons = $('wipeCoupons').checked;
    const step1 = confirm(
      `정말 모든 참여자 데이터(소속·이름·글·전화번호)를 삭제할까요?${includeCoupons ? '\n쿠폰 목록도 함께 삭제됩니다.' : ''}\n이 작업은 되돌릴 수 없습니다.`
    );
    if (!step1) return;
    const typed = prompt('한 번 더 확인합니다. 아래 칸에 "전체삭제" 라고 입력하세요.');
    if (typed === null) return;
    if (typed.trim() !== '전체삭제') return toast('확인 문구가 일치하지 않아 취소했습니다.', true);
    try {
      const r = await api('/wipe', { method: 'POST', json: { confirm: '전체삭제', includeCoupons } });
      revealedPhones.clear();
      toast(`삭제 완료: 참여자 ${r.deleted.participants}명, 쿠폰 ${r.deleted.coupons}개`);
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
