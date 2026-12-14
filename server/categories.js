// '남길 글' 유형 목록 — 2번 부스 "2030 수업 연구회 · 연구학교"
// 순서·문구를 바꾸려면 이 파일만 고치면 됩니다. (key 는 DB 에 저장되므로 행사 중에는 바꾸지 마세요)
const CATEGORY_GROUPS = [
  {
    label: '궁금한 점 질문하기',
    items: [
      { key: 'q_2030', emoji: '❓', label: '2030 수업 궁금해요', placeholder: '2030 수업에서 궁금한 점을 자유롭게 적어 주세요.' },
      { key: 'q_school', emoji: '🏫', label: '연구학교 궁금해요', placeholder: '연구학교 운영·성과에 대해 궁금한 점을 적어 주세요.' },
      { key: 'q_join', emoji: '🤝', label: '함께하고 싶어요', placeholder: '2030 수업 연구회와 함께하고 싶은 점을 적어 주세요.' },
      { key: 'q_material', emoji: '📚', label: '자료·사례 요청', placeholder: '받아 보고 싶은 수업 자료나 사례를 적어 주세요.' },
    ],
  },
  {
    label: '소감·의견 나누기',
    items: [
      { key: 'r_booth', emoji: '💬', label: '부스 체험 소감', placeholder: '부스를 보고 느낀 점을 적어 주세요.' },
      { key: 'r_apply', emoji: '💡', label: '내 수업에 적용하고 싶어요', placeholder: '우리 반·우리 학교에 해 보고 싶은 아이디어를 적어 주세요.' },
      { key: 'r_future', emoji: '🔭', label: '미래 교실에 바라요', placeholder: '2030 미래 교실에 바라는 모습을 적어 주세요.' },
      { key: 'r_cheer', emoji: '🙌', label: '응원·감사 한마디', placeholder: '연구회·연구학교 선생님들께 응원 한마디!' },
    ],
  },
  {
    label: '기타',
    items: [{ key: 'etc', emoji: '✏️', label: '기타 남기고 싶은 말', placeholder: '그 밖에 남기고 싶은 말을 자유롭게 적어 주세요.' }],
  },
];

const CATEGORIES = CATEGORY_GROUPS.flatMap((g) =>
  g.items.map((item) => ({ ...item, group: g.label, isQuestion: item.key.startsWith('q_') }))
);
const CATEGORY_BY_KEY = new Map(CATEGORIES.map((c) => [c.key, c]));

function categoryInfo(key) {
  const c = CATEGORY_BY_KEY.get(key);
  return c ? { key: c.key, emoji: c.emoji, label: c.label, isQuestion: c.isQuestion } : null;
}

module.exports = { CATEGORY_GROUPS, CATEGORIES, CATEGORY_BY_KEY, categoryInfo };
