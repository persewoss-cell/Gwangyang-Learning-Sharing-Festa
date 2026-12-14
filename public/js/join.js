// 참여 화면
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const form = $('form');
  const errorBox = $('error');
  const submitBtn = $('submit');
  const imageInput = $('image');
  const preview = $('preview');
  const removePhotoBtn = $('removePhoto');

  let maxLength = 100;
  let maxImageBytes = 2 * 1024 * 1024;
  let imagesEnabled = true;
  let photoBlob = null;
  let previewUrl = null;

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

  function charCount(s) {
    return Array.from(s).length;
  }

  $('phone').addEventListener('input', (e) => {
    e.target.value = formatPhoneInput(e.target.value);
  });

  $('content').addEventListener('input', (e) => {
    const chars = Array.from(e.target.value);
    if (chars.length > maxLength) e.target.value = chars.slice(0, maxLength).join('');
    $('count').textContent = String(charCount(e.target.value));
  });

  // 휴대폰 사진(보통 3~8MB)을 긴 변 1280px JPEG 로 줄여 2MB 제한 안에 맞춥니다.
  async function resizeImage(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('이 사진은 열 수 없어요. 다른 사진을 골라 주세요.'));
        el.src = url;
      });
      const MAX = 1280;
      const scale = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      for (const q of [0.85, 0.72, 0.6, 0.45]) {
        const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
        if (blob && blob.size <= maxImageBytes) return blob;
      }
      throw new Error('사진 용량이 너무 커요. 다른 사진을 골라 주세요.');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function clearPhoto() {
    photoBlob = null;
    imageInput.value = '';
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    preview.removeAttribute('src');
    preview.classList.add('hidden');
    removePhotoBtn.classList.add('hidden');
  }

  imageInput.addEventListener('change', async () => {
    const file = imageInput.files && imageInput.files[0];
    if (!file) return;
    showError('');
    if (!/^image\//.test(file.type)) {
      clearPhoto();
      return showError('사진 파일만 올릴 수 있어요.');
    }
    $('photoLabel').textContent = '사진 준비 중…';
    try {
      photoBlob = await resizeImage(file);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(photoBlob);
      preview.src = previewUrl;
      preview.classList.remove('hidden');
      removePhotoBtn.classList.remove('hidden');
    } catch (err) {
      clearPhoto();
      showError(err.message);
    } finally {
      $('photoLabel').textContent = '📷 사진 선택하기';
    }
  });

  removePhotoBtn.addEventListener('click', clearPhoto);

  function validate() {
    const nickname = $('nickname').value.trim();
    const phoneDigits = $('phone').value.replace(/\D/g, '');
    const content = $('content').value.trim();
    if (!nickname) return '닉네임을 입력해 주세요.';
    if (!/^010\d{8}$/.test(phoneDigits)) return '전화번호를 010으로 시작하는 11자리로 입력해 주세요.';
    if (!content) return '글 내용을 입력해 주세요.';
    if (charCount(content) > maxLength) return `글은 ${maxLength}자 이내로 써 주세요.`;
    if (!$('consent').checked) return '개인정보 수집·이용에 동의해 주세요.';
    return '';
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
    if (problem) return showError(problem);
    showError('');

    const fd = new FormData();
    fd.append('nickname', $('nickname').value.trim());
    fd.append('phone', $('phone').value);
    fd.append('content', $('content').value.trim());
    fd.append('consent', 'true');
    if (imagesEnabled && photoBlob) fd.append('image', photoBlob, 'photo.jpg');

    submitBtn.disabled = true;
    submitBtn.textContent = '등록 중…';
    try {
      const res = await fetch('/api/participants', {
        method: 'POST',
        body: fd,
        headers: { 'X-Device-Id': deviceId() },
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
      const res = await fetch('/api/status');
      const s = await res.json();
      maxLength = s.maxContentLength || maxLength;
      maxImageBytes = s.maxImageBytes || maxImageBytes;
      imagesEnabled = s.imagesEnabled !== false;
      $('max').textContent = String(maxLength);
      $('content').maxLength = maxLength;
      $('imageField').classList.toggle('hidden', !imagesEnabled);
      if (!s.acceptingOpen) {
        $('closed').textContent = s.closedMessage || '지금은 참여 접수를 받지 않습니다.';
        $('closed').classList.remove('hidden');
        form.classList.add('hidden');
      } else if (s.soldOut) {
        $('closed').textContent = '안내: 쿠폰이 모두 소진되었습니다. 글은 계속 남길 수 있어요.';
        $('closed').classList.remove('hidden', 'notice-error');
      }
    } catch {
      /* 상태를 못 불러와도 제출은 가능 (서버가 최종 판단) */
    }
  }

  loadStatus();
})();
