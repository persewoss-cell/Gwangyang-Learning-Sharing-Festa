// 참여 화면 — 작성 → 내 포스트잇 화면 → [운영진 확인]으로 기념품 지급
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const form = $('form');
  const errorBox = $('error');
  const submitBtn = $('submit');
  const categorySelect = $('category');
  const contentBox = $('content');
  const TOKEN_KEY = 'festa-post-token';

  const SOLD_OUT_RECHECK_MS = 10000;

  let maxLength = 100;
  let soldOutTimer = null;
  const placeholders = new Map(); // 유형 key -> 안내 문구

  // ── 브라우저 저장소 (사생활 보호 모드 등에서 실패해도 동작하게) ──
  const store = {
    get(k) {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, v);
      } catch {
        /* 저장 못 해도 이번 화면에서는 계속 사용 가능 */
      }
    },
    remove(k) {
      try {
        localStorage.removeItem(k);
      } catch {
        /* 무시 */
      }
    },
  };
  let postToken = store.get(TOKEN_KEY);

  // 기기 식별용 무작위 ID (rate limit 에만 사용, 개인정보 아님)
  function deviceId() {
    let id = store.get('festa-device-id');
    if (!id) {
      id = (crypto.randomUUID && crypto.randomUUID()) || String(Math.random()).slice(2) + Date.now();
      store.set('festa-device-id', id);
    }
    return id;
  }

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.classList.toggle('hidden', !msg);
    if (msg) errorBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  const charCount = (s) => Array.from(s).length;

  contentBox.addEventListener('input', () => {
    const chars = Array.from(contentBox.value);
    if (chars.length > maxLength) contentBox.value = chars.slice(0, maxLength).join('');
    $('count').textContent = String(charCount(contentBox.value));
  });

  // 유형을 고르면 글 상자 안내 문구가 바뀌고 바로 쓸 수 있게 포커스
  categorySelect.addEventListener('change', () => {
    contentBox.placeholder = placeholders.get(categorySelect.value) || '';
    if (!contentBox.value) contentBox.focus({ preventScroll: true });
  });

  function buildCategoryOptions(groups) {
    for (const group of groups) {
      const og = document.createElement('optgroup');
      og.label = group.label;
      for (const item of group.items) {
        const opt = document.createElement('option');
        opt.value = item.key;
        opt.textContent = `${item.emoji} ${item.label}`;
        og.appendChild(opt);
        placeholders.set(item.key, item.placeholder);
      }
      categorySelect.appendChild(og);
    }
  }

  function validate() {
    if (!$('affiliation').value.trim()) return ['소속을 입력해 주세요.', 'affiliation'];
    if (!$('position').value.trim()) return ['직위를 입력해 주세요.', 'position'];
    if (!$('name').value.trim()) return ['이름을 입력해 주세요.', 'name'];
    if (!categorySelect.value) return ['글 유형을 선택해 주세요.', 'category'];
    const content = contentBox.value.trim();
    if (!content) return ['글 내용을 입력해 주세요.', 'content'];
    if (charCount(content) > maxLength) return [`글은 ${maxLength}자 이내로 써 주세요.`, 'content'];
    return null;
  }

  function fmtTime(iso) {
    return new Date(iso).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  // ── 내 포스트잇 화면 ─────────────────────────────────
  function showMine(post, { fresh } = {}) {
    form.classList.add('hidden');
    $('closed').classList.add('hidden');
    $('mineTitle').textContent = fresh ? '🎉 등록되었습니다!' : '📌 내가 남긴 포스트잇';

    const tag = $('myTag');
    if (post.category) {
      tag.textContent = `${post.category.emoji} ${post.category.label}`; // textContent → XSS 방지
      tag.classList.toggle('is-question', Boolean(post.category.isQuestion));
      tag.classList.toggle('is-hanji', post.category.theme === 'hanji');
      tag.classList.remove('hidden');
    } else {
      tag.classList.add('hidden');
    }
    $('myContent').textContent = post.content;
    $('myAuthor').textContent = post.author;

    const giftBox = $('giftBox');
    if (post.giftedAt) {
      giftBox.classList.add('hidden');
      $('giftTime').textContent = `${fmtTime(post.giftedAt)} 수령`;
      $('giftDone').classList.remove('hidden');
    } else {
      $('giftDone').classList.add('hidden');
      giftBox.classList.remove('hidden');
      const soldOut = !post.giftAvailable;
      applyGiftMode(!soldOut);
      giftBox.classList.toggle('sold-out', soldOut);
      $('giftGuide').textContent = soldOut
        ? '참여해 주셔서 감사합니다!'
        : '운영진에게 보여주시고 기념품을 수령하세요.';
      $('confirmBtn').classList.toggle('hidden', soldOut);
      $('giftWarn').classList.toggle('hidden', soldOut);
    }
    // 아직 못 받았으면 10초마다 다시 확인
    // → 기념품이 소진되면 버튼·기념품 문구가 사라지고, 다시 채우면 [운영진 확인] 버튼이 저절로 나타남
    clearTimeout(soldOutTimer);
    if (!post.giftedAt) soldOutTimer = setTimeout(recheckMine, SOLD_OUT_RECHECK_MS);
    $('mine').classList.remove('hidden');
    if (fresh) window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function showDone(message, { duplicate = false } = {}) {
    form.classList.add('hidden');
    $('doneMsg').textContent = message;
    $('doneHint').classList.toggle('hidden', !duplicate); // 다른 브라우저로 다시 연 경우: 운영진이 관리자 화면에서 지급
    $('done').classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // [운영진 확인]
  $('confirmBtn').addEventListener('click', async () => {
    if (!confirm('기념품을 지급할까요?\n(운영진이 누르는 버튼입니다)')) return;
    const btn = $('confirmBtn');
    btn.disabled = true;
    btn.textContent = '처리 중…';
    try {
      const res = await fetch('/api/my-post/confirm', { method: 'POST', headers: { 'X-Post-Token': postToken || '' } });
      const data = await res.json().catch(() => ({}));
      if (data.post) showMine(data.post);
      if (!res.ok && data.error) alert(data.error);
      if (res.status === 404) resetToForm();
    } catch {
      alert('인터넷 연결을 확인하고 다시 눌러 주세요.');
    } finally {
      btn.disabled = false;
      btn.textContent = '운영진 확인';
    }
  });

  function resetToForm() {
    postToken = null;
    store.remove(TOKEN_KEY);
    $('mine').classList.add('hidden');
    form.classList.remove('hidden');
  }

  // ── 제출 ───────────────────────────────────────────
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const problem = validate();
    if (problem) {
      showError(problem[0]);
      $(problem[1]).focus({ preventScroll: true });
      return;
    }
    showError('');

    submitBtn.disabled = true;
    submitBtn.textContent = '등록 중…';
    try {
      const res = await fetch('/api/participants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Id': deviceId() },
        body: JSON.stringify({
          affiliation: $('affiliation').value.trim(),
          position: $('position').value.trim(),
          name: $('name').value.trim(),
          category: categorySelect.value,
          content: contentBox.value.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        postToken = data.token;
        store.set(TOKEN_KEY, data.token); // 창을 닫았다 열어도 내 포스트잇이 다시 뜨게
        return showMine(data.post, { fresh: true });
      }
      if (data.duplicate) return showDone(data.error || '이미 참여하셨습니다', { duplicate: true });
      if (data.closed) {
        $('closed').textContent = data.error;
        $('closed').classList.remove('hidden');
        form.classList.add('hidden');
        return undefined;
      }
      return showError(data.error || '등록하지 못했어요. 잠시 후 다시 시도해 주세요.');
    } catch {
      return showError('인터넷 연결을 확인하고 다시 시도해 주세요.');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = '등록하기';
    }
  });

  // ── 시작: 이미 이 휴대폰에서 참여했다면 내 포스트잇 화면으로 ──
  function recheckMine() {
    if (document.hidden) {
      soldOutTimer = setTimeout(recheckMine, SOLD_OUT_RECHECK_MS); // 화면이 꺼져 있으면 요청 없이 다음으로
      return;
    }
    loadMyPost();
  }

  async function loadMyPost() {
    if (!postToken) return false;
    try {
      const res = await fetch('/api/my-post', { headers: { 'X-Post-Token': postToken }, cache: 'no-store' });
      if (res.status === 404) {
        resetToForm(); // 관리자가 데이터를 지운 경우 등
        return false;
      }
      const data = await res.json();
      showMine(data.post);
      return true;
    } catch {
      return false;
    }
  }

  async function loadStatus() {
    try {
      const res = await fetch('/api/status', { cache: 'no-store' });
      const s = await res.json();
      maxLength = s.maxContentLength || maxLength;
      $('max').textContent = String(maxLength);
      contentBox.maxLength = maxLength;
      buildCategoryOptions(s.categoryGroups || []);
      return s;
    } catch {
      showError('접속이 원활하지 않아요. 새로고침해 주세요.');
      return null;
    }
  }

  (async () => {
    const [s, hasPost] = await Promise.all([loadStatus(), loadMyPost()]);
    if (hasPost || !s) return;
    if (!s.acceptingOpen) {
      $('closed').textContent = s.closedMessage || '지금은 참여 접수를 받지 않습니다.';
      $('closed').classList.remove('hidden');
      form.classList.add('hidden');
    }
    applyGiftMode(s.giftAvailable);
  })();

  // 기념품이 모두 소진되면 '기념품' 문구를 숨김 (다시 채우면 돌아옴). 15초마다 확인
  function applyGiftMode(available) {
    $('cta').textContent = available ? '한마디 남기고 기념품 받아 가세요!' : '한마디 남겨 주세요!';
    $('doneHint').classList.toggle('gift-off', !available);
  }
  setInterval(async () => {
    if (document.hidden) return;
    try {
      const s = await (await fetch('/api/status', { cache: 'no-store' })).json();
      applyGiftMode(s.giftAvailable);
    } catch {
      /* 다음 확인 때 다시 */
    }
  }, 15000);

  // 다른 앱에 갔다 돌아오면 지급 상태 새로고침
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && postToken && !$('mine').classList.contains('hidden')) loadMyPost();
  });
})();
