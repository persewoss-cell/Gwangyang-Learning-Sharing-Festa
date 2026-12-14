// 참여 화면
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const form = $('form');
  const errorBox = $('error');
  const submitBtn = $('submit');
  const categorySelect = $('category');
  const contentBox = $('content');

  let maxLength = 100;
  const placeholders = new Map(); // 유형 key -> 안내 문구

  // 기기 식별용 무작위 ID (rate limit 에만 사용, 개인정보 아님)
  function deviceId() {
    try {
      let id = localStorage.getItem('festa-device-id');
      if (!id) {
        id = (crypto.randomUUID && crypto.randomUUID()) || String(Math.random()).slice(2) + Date.now();
        localStorage.setItem('festa-device-id', id);
      }
      return id;
    } catch {
      return 'no-storage';
    }
  }

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.classList.toggle('hidden', !msg);
    if (msg) errorBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // 010-1234-5678 형태로 자동 하이픈
  function formatPhoneInput(v) {
    const d = v.replace(/\D/g, '').slice(0, 11);
    if (d.length < 4) return d;
    if (d.length < 8) return `${d.slice(0, 3)}-${d.slice(3)}`;
    return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  }

  const charCount = (s) => Array.from(s).length;

  $('phone').addEventListener('input', (e) => {
    e.target.value = formatPhoneInput(e.target.value);
  });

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
    if (!/^010\d{8}$/.test($('phone').value.replace(/\D/g, ''))) {
      return ['전화번호를 010으로 시작하는 11자리로 입력해 주세요.', 'phone'];
    }
    if (!categorySelect.value) return ['글 유형을 선택해 주세요.', 'category'];
    const content = contentBox.value.trim();
    if (!content) return ['글 내용을 입력해 주세요.', 'content'];
    if (charCount(content) > maxLength) return [`글은 ${maxLength}자 이내로 써 주세요.`, 'content'];
    if (!$('consent').checked) return ['개인정보 수집·이용에 동의해 주세요.', 'consent'];
    return null;
  }

  function showDone(message, soldOut) {
    form.classList.add('hidden');
    $('doneEmoji').textContent = soldOut ? '🙏' : '🎉';
    $('doneMsg').textContent = message;
    $('done').classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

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
          phone: $('phone').value,
          category: categorySelect.value,
          content: contentBox.value.trim(),
          consent: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) return showDone(data.message, data.soldOut);
      if (data.duplicate) return showDone(data.error || '이미 참여하셨습니다', true);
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

  async function loadStatus() {
    try {
      const res = await fetch('/api/status', { cache: 'no-store' });
      const s = await res.json();
      maxLength = s.maxContentLength || maxLength;
      $('max').textContent = String(maxLength);
      contentBox.maxLength = maxLength;
      buildCategoryOptions(s.categoryGroups || []);
      if (!s.acceptingOpen) {
        $('closed').textContent = s.closedMessage || '지금은 참여 접수를 받지 않습니다.';
        $('closed').classList.remove('hidden');
        form.classList.add('hidden');
      } else if (s.soldOut) {
        $('closed').textContent = '안내: 쿠폰이 모두 소진되었습니다. 글은 계속 남길 수 있어요.';
        $('closed').classList.remove('hidden', 'notice-error');
      }
    } catch {
      showError('접속이 원활하지 않아요. 새로고침해 주세요.');
    }
  }

  loadStatus();
})();
