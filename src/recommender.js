// Bộ gợi ý nhóm & chủ đề ôn tập.
// Hiện dùng luật (rule-based). Thiết kế theo dạng "scorer" có thể thay thế để sau này cắm mô hình AI
// mà không phải thiết kế lại hệ thống (Extensibility). Nếu scorer lỗi, hệ thống tự dùng phương án dự phòng
// để sinh viên vẫn tìm và tham gia nhóm được (Fault Tolerance).
// Bộ gợi ý chỉ nhận THÔNG TIN CÔNG KHAI của nhóm, nên không thể làm lộ nội dung riêng tư.

const PUBLIC_FIELDS = ['id', 'name', 'description', 'capacity', 'schedule_note', 'status', 'subject', 'semester', 'lecturer',
  'course_class', 'leader', 'creator', 'mentor_list', 'students', 'mentors', 'is_full', 'my_role', 'pending_request_id', 'created_at'];
const toPublic = (g) => Object.fromEntries(PUBLIC_FIELDS.filter((k) => k in g).map((k) => [k, g[k]]));

/** Scorer mặc định dựa trên luật */
function ruleScorer(group, ctx) {
  let score = 0; const why = [];
  if (ctx.interests.has(group.subject.id)) { score += 3; why.push('Đúng môn bạn quan tâm'); }
  const fill = group.students / group.capacity;
  if (fill >= 0.3 && fill <= 0.8) { score += 1; why.push('Nhóm đang hoạt động, còn chỗ'); }
  if (group.mentors > 1) { score += 0.5; why.push(`${group.mentors} mentor hỗ trợ`); }
  return { score, why };
}

/**
 * Gợi ý nhóm cho mentee.
 * @param {object[]} candidates nhóm đang hoạt động (đã lọc: chưa tham gia, còn chỗ, có mentor)
 * @param {{ interests: Set<number> }} ctx
 * @param {{ scorer?: Function, limit?: number, log?: Function }} opt
 * @returns {{ items: object[], fallback: boolean }}
 */
function recommendGroups(candidates, ctx, { scorer = ruleScorer, limit = 6, log = console.error } = {}) {
  const safe = candidates.map(toPublic);
  try {
    const items = safe.map((g) => ({ ...g, ...scorer(g, ctx) }))
      .filter((g) => g.score >= 3).sort((a, b) => b.score - a.score).slice(0, limit);
    return { items, fallback: false };
  } catch (e) {
    log('[recommender] lỗi, dùng phương án dự phòng:', e.message);
    const items = [...safe].sort((a, b) => b.students - a.students).slice(0, limit).map((g) => ({ ...g, why: ['Nhóm phổ biến'] }));
    return { items, fallback: true };
  }
}

const norm = (s) => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');

/**
 * Gợi ý chủ đề ôn tập tiếp theo cho nhóm: lấy danh sách chủ đề của môn theo thứ tự,
 * đánh dấu chủ đề đã có buổi học (so khớp tiêu đề lịch học), đề xuất các chủ đề chưa học.
 * @param {{id:number,title:string,description:string,position:number}[]} topics
 * @param {string[]} sessionTitles tiêu đề các buổi học đã/đang lên lịch của nhóm
 */
function suggestTopics(topics, sessionTitles, { limit = 3, log = console.error } = {}) {
  try {
    const done = sessionTitles.map(norm);
    const marked = [...topics].sort((a, b) => a.position - b.position).map((t) => {
      const key = norm(t.title);
      return { ...t, covered: done.some((s) => s.includes(key) || key.includes(s)) };
    });
    return { all: marked, next: marked.filter((t) => !t.covered).slice(0, limit), fallback: false };
  } catch (e) {
    log('[recommender] lỗi gợi ý chủ đề:', e.message);
    return { all: topics, next: topics.slice(0, limit), fallback: true };
  }
}

module.exports = { recommendGroups, suggestTopics, ruleScorer, toPublic };
