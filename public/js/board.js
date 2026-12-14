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

  document.getElementById('joinUrl').textContent = location.host;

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
      tag.className = `note-tag${post.category.isQuestion ? ' is-question' : ''}`;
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

    firstLoad = false;
    countEl.textContent = String(cards.size);
    empty.classList.toggle('hidden', cards.size > 0);
  }

  async function poll() {
    try {
      const res = await fetch('/api/posts', { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      render(data.posts || []);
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
