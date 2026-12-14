// 게시판 표시용 이름 가리기: 김수 → 김○, 김민수 → 김○수, 남궁민수 → 남○○수
function maskName(name) {
  const chars = Array.from(String(name || '').trim());
  if (chars.length === 0) return '';
  if (chars.length === 1) return '○';
  if (chars.length === 2) return `${chars[0]}○`;
  return `${chars[0]}${'○'.repeat(chars.length - 2)}${chars[chars.length - 1]}`;
}

/** 게시판에 보여 줄 작성자 표시: "광양중동초 교사 김○수" */
function publicAuthor(p) {
  if (!p.name && p.nickname) return p.nickname; // 이전 버전 데이터
  return [p.affiliation, p.position, maskName(p.name)].filter(Boolean).join(' ');
}

/** 관리자 화면용 전체 표시 */
function fullAuthor(p) {
  if (!p.name && p.nickname) return p.nickname;
  return [p.affiliation, p.position, p.name].filter(Boolean).join(' ');
}

module.exports = { maskName, publicAuthor, fullAuthor };
