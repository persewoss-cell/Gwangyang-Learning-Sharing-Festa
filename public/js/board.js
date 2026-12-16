// 게시판 화면 — 4초마다 새 글을 확인해 새로고침 없이 붙입니다.
(function () {
  'use strict';

  const POLL_MS = 4000;
  const FRESH_MS = 8000;
  const COLORS = ['#fff3a3', '#ffd6e7', '#c9f2d0', '#cfe8ff', '#ffe0b8', '#e5d9ff', '#d3f9f1', '#fffbd1'];

  const board = document.getElementById('board');
  const empty = document.getElementById('empty');
  const live = document.getElementById('live');
  const countEl = document.getElementById('count');
  const cards = new Map(); // id -> element
  let firstLoad = true;

  // ── 자동 스크롤 ──────────────────────────────────────────────
  // 포스트잇이 화면을 넘치면: 맨 위에서 잠시 멈춤 → 천천히 내려감 → 맨 아래에서 잠시 멈춤
  // → 맨 위로 올라감 → 반복. 새 글이 붙으면 바로 맨 위로.
  const autoScroll = (() => {
    const SPEED_PER_SCREEN = 0.03; // 1초에 화면 높이의 3%씩 (1080 화면 ≈ 32px/초)
    const TOP_PAUSE_MS = 6000; // 맨 위에서 멈춰 있는 시간
    const BOTTOM_PAUSE_MS = 4000; // 맨 아래에서 멈춰 있는 시간
    const USER_PAUSE_MS = 15000; // 사람이 직접 스크롤하면 잠시 쉼

    let pauseUntil = performance.now() + TOP_PAUSE_MS;
    let atBottom = false;
    let needSync = true; // 멈췄다 다시 움직일 때 현재 위치부터 이어감
    let pos = 0; // 소수점 위치 (scrollTo 는 정수로 반올림되므로 따로 보관)
    let last = null;

    const maxScroll = () => document.documentElement.scrollHeight - window.innerHeight;

    function toTop() {
      atBottom = false;
      needSync = true;
      pauseUntil = performance.now() + TOP_PAUSE_MS;
      if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function step(now) {
      const dt = last === null ? 0 : Math.min((now - last) / 1000, 0.1);
      last = now;
      if (now >= pauseUntil) {
        if (atBottom) {
          toTop();
        } else {
          const max = maxScroll();
          if (max > 2) {
            if (needSync) {
              pos = window.scrollY;
              needSync = false;
            }
            pos += window.innerHeight * SPEED_PER_SCREEN * dt;
            if (pos >= max) {
              window.scrollTo(0, max);
              atBottom = true;
              pauseUntil = now + BOTTOM_PAUSE_MS;
            } else {
              window.scrollTo(0, pos);
            }
          }
        }
      }
      requestAnimationFrame(step);
    }

    function userPause() {
      atBottom = false;
      needSync = true;
      pauseUntil = performance.now() + USER_PAUSE_MS;
    }
    for (const ev of ['wheel', 'touchstart', 'keydown', 'mousedown']) {
      window.addEventListener(ev, userPause, { passive: true });
    }

    requestAnimationFrame(step);
    return { toTop };
  })();

  // id 로부터 항상 같은 난수를 만들어, 다시 그려도 색·기울기가 바뀌지 않게 함
  function seeded(id) {
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) {
      h ^= id.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return () => {
      h ^= h << 13;
      h ^= h >>> 17;
      h ^= h << 5;
      return ((h >>> 0) % 10000) / 10000;
    };
  }

  function createCard(post) {
    const rand = seeded(post.id);
    const el = document.createElement('article');
    el.className = 'note';
    el.dataset.id = post.id;
    el.style.background = COLORS[Math.floor(rand() * COLORS.length)];
    el.style.setProperty('--rot', `${(rand() * 8 - 4).toFixed(2)}deg`);
    el.style.setProperty('--dx', `${Math.round(rand() * 16 - 8)}px`);
    el.style.setProperty('--dy', `${Math.round(rand() * 18 - 6)}px`);
    if (post.content.length > 70 && rand() < 0.4) el.classList.add('wide');

    if (post.category) {
      const tag = document.createElement('span');
      tag.className = `note-tag${post.category.isQuestion ? ' is-question' : ''}${post.category.theme === 'hanji' ? ' is-hanji' : ''}`;
      tag.textContent = `${post.category.emoji} ${post.category.label}`;
      el.appendChild(tag);
    }
    const content = document.createElement('p');
    content.className = 'note-content';
    content.textContent = post.content; // textContent → HTML 이 실행되지 않음 (XSS 방지)
    el.appendChild(content);

    const nick = document.createElement('p');
    nick.className = 'note-nick';
    nick.textContent = post.author; // 서버에서 이름 가운데를 가려서 보냄
    el.appendChild(nick);
    return el;
  }

  function removeCard(id) {
    const el = cards.get(id);
    if (!el) return;
    cards.delete(id);
    el.classList.add('leave');
    setTimeout(() => el.remove(), 550);
  }

  function render(posts) {
    const ids = new Set(posts.map((p) => p.id));

    // 숨김 처리됐거나 60개 밖으로 밀려난 카드 제거
    for (const id of [...cards.keys()]) if (!ids.has(id)) removeCard(id);

    // 새 카드: 서버는 최신순으로 주므로, 오래된 것부터 맨 앞에 끼워 넣으면 순서가 맞음
    const fresh = posts.filter((p) => !cards.has(p.id));
    for (const post of fresh.reverse()) {
      const el = createCard(post);
      cards.set(post.id, el);
      if (firstLoad) {
        board.appendChild(el); // 첫 화면은 애니메이션 없이 순서대로
      } else {
        el.classList.add('enter', 'fresh');
        board.insertBefore(el, board.firstChild);
        setTimeout(() => el.classList.remove('fresh'), FRESH_MS);
      }
    }
    if (firstLoad) {
      // appendChild 로 오래된 것부터 넣었으므로 최신순으로 다시 정렬
      for (const p of posts) board.appendChild(cards.get(p.id));
    }

    // 새 글이 붙으면 맨 위로 올라가 보여 줌 (첫 화면 제외)
    if (!firstLoad && fresh.length > 0) autoScroll.toTop();

    firstLoad = false;
    countEl.textContent = String(cards.size);
    empty.classList.toggle('hidden', cards.size > 0);
  }

  // 기념품이 모두 소진되면 '기념품을 드려요' 문구를 숨김 (다시 채우면 돌아옴)
  function applyGiftMode(available) {
    const ask = document.getElementById('qrAsk');
    ask.textContent = available ? '질문·소감을 남겨 주시면' : '질문·소감을 남겨 주세요!';
    ask.classList.toggle('qr-strong', !available);
    document.getElementById('qrGift').classList.toggle('hidden', !available);
  }

  async function poll() {
    try {
      const res = await fetch('/api/posts', { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      render(data.posts || []);
      applyGiftMode(data.giftAvailable !== false);
      live.classList.remove('off');
    } catch {
      live.classList.add('off');
    } finally {
      setTimeout(poll, POLL_MS);
    }
  }

  document.getElementById('fullscreen').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen();
  });

  poll();
})();
