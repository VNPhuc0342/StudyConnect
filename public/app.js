/* StudyConnect — giao diện SPA (JavaScript thuần, không dùng inline script để tuân thủ CSP).
 * Lưu ý: việc ẩn/hiện nút ở đây chỉ phục vụ trải nghiệm. Mọi quyền đều được kiểm tra lại ở backend. */
'use strict';

// ============ Tiện ích ============
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toDate = (s) => (s ? new Date(/Z$|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z') : null);
const fmt = (s) => { const d = toDate(s); return d ? d.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' }) : ''; };
const fmtDay = (s) => { const d = toDate(s); return d ? d.toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit' }) : ''; };
const fmtTime = (s) => { const d = toDate(s); return d ? d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : ''; };
const size = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
const ROLE_LABEL = { mentee: 'Mentee', mentor: 'Mentor', admin: 'Admin' };
const GROLE_LABEL = { leader: 'Trưởng nhóm (mentor)', member: 'Thành viên', mentor: 'Mentor' };
const roleBadge = (r) => `<span class="badge ${r === 'mentor' ? 'mentor' : r === 'admin' ? 'admin' : ''}">${ROLE_LABEL[r] || esc(r)}</span>`;
const gRoleBadge = (r) => `<span class="badge ${r === 'mentor' ? 'mentor' : r === 'leader' ? 'ok' : 'gray'}">${GROLE_LABEL[r] || esc(r)}</span>`;
const STATUS = {
  pending: ['warn', 'Đang chờ'], approved: ['ok', 'Đã duyệt'], rejected: ['danger', 'Từ chối'], accepted: ['ok', 'Đã chấp nhận'],
  declined: ['danger', 'Đã từ chối'], cancelled: ['gray', 'Đã hủy'], resolved: ['ok', 'Đã xử lý'], dismissed: ['gray', 'Không vi phạm'],
};
const statusBadge = (s) => `<span class="badge ${(STATUS[s] || ['gray'])[0]}">${(STATUS[s] || [0, esc(s)])[1]}</span>`;
const empty = (t) => `<div class="empty">${t}</div>`;

let ME = null;
let SUBJECTS = [];
let pollTimer = null;

async function api(method, url, body, isForm) {
  const opt = { method, headers: { 'X-Requested-With': 'StudyConnect' }, credentials: 'same-origin' };
  if (body !== undefined) {
    if (isForm) opt.body = body;
    else { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  }
  const res = await fetch('/api' + url, opt);
  let data = null;
  try { data = await res.json(); } catch { /* không có body */ }
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/auth/')) { ME = null; location.hash = '#/login'; }
    if (res.status === 403 && data?.error?.includes('bị khóa')) { ME = null; location.hash = '#/login'; }
    throw new Error(data?.error || `Lỗi ${res.status}`);
  }
  return data;
}

function toast(msg, type = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.textContent = msg;
  $('#toast-root').appendChild(t);
  setTimeout(() => t.remove(), 3800);
}

function formToObj(form) {
  const o = {};
  new FormData(form).forEach((v, k) => {
    if (k.endsWith('[]')) { const kk = k.slice(0, -2); (o[kk] = o[kk] || []).push(v); } else o[k] = v;
  });
  form.querySelectorAll('input[type=checkbox][name$="[]"]').forEach((c) => { const kk = c.name.slice(0, -2); o[kk] = o[kk] || []; });
  return o;
}

// ============ Modal ============
function closeModal() { $('#modal-root').innerHTML = ''; }
function openModal(title, bodyHTML, onSubmit, submitLabel = 'Lưu', danger = false) {
  $('#modal-root').innerHTML = `<div class="modal-bg"><form class="modal" novalidate>
    <h2>${esc(title)}</h2>${bodyHTML}
    <div class="actions"><button type="button" class="btn" data-act="close-modal">Hủy</button>
    <button class="btn ${danger ? 'danger' : 'primary'}" type="submit">${esc(submitLabel)}</button></div></form></div>`;
  const form = $('#modal-root form');
  const first = form.querySelector('input,select,textarea');
  if (first) first.focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try { await onSubmit(formToObj(form), form); closeModal(); } catch (err) { toast(err.message, 'err'); } finally { btn.disabled = false; }
  };
}
const subjectOptions = (sel, list = SUBJECTS, withAll = false) =>
  (withAll ? '<option value="">Tất cả môn học</option>' : '') + list.map((s) => `<option value="${s.id}" ${String(sel) === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
const subjectChecks = (selected = [], list = SUBJECTS) => `<div class="checks">${list.map((s) =>
  `<label><input type="checkbox" name="subject_ids[]" value="${s.id}" ${selected.includes(s.id) ? 'checked' : ''}> ${esc(s.name)}</label>`).join('')}</div>`;

// ============ Layout & điều hướng ============
const ICON = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 3 1 9l11 6 9-4.9V17h2V9L12 3zm-7 9.2v4L12 20l7-3.8v-4L12 16l-7-3.8z"/></svg>';
function navFor(role) {
  const common = [['#/groups', 'Tìm nhóm học tập'], ['#/my-groups', 'Nhóm của tôi'], ['#/schedule', 'Lịch học của tôi']];
  if (role === 'mentee') return [...common, ['#/messages', 'Tin nhắn'], ['sep', 'Khóa trên'], ['#/mentors', 'Tìm mentor'], ['#/connections', 'Kết nối của tôi'], ['#/guides', 'Hướng dẫn ôn tập'], ['sep', 'Tài khoản'], ['#/notifications', 'Thông báo'], ['#/profile', 'Hồ sơ']];
  if (role === 'mentor') return [...common, ['#/messages', 'Tin nhắn'], ['sep', 'Mentor'], ['#/approvals', 'Duyệt thành viên'], ['#/mentees', 'Mentee của tôi'], ['#/connections', 'Kết nối'], ['#/guides', 'Hướng dẫn ôn tập'], ['#/mentors', 'Các mentor khác'], ['sep', 'Tài khoản'], ['#/notifications', 'Thông báo'], ['#/profile', 'Hồ sơ']];
  return [['#/admin', 'Tổng quan'], ['#/admin/groups', 'Duyệt & quản lý nhóm'], ['#/admin/users', 'Người dùng & mentor'], ['#/admin/reports', 'Báo cáo vi phạm'], ['#/admin/moderation', 'Kiểm duyệt ngôn từ'], ['#/admin/subjects', 'Môn học'], ['#/admin/logs', 'Nhật ký quản trị'], ['sep', 'Nội dung'], ['#/guides', 'Hướng dẫn ôn tập'], ['sep', 'Tài khoản'], ['#/notifications', 'Thông báo'], ['#/profile', 'Hồ sơ']];
}
function shell(html) {
  const cur = location.hash.split('?')[0];
  const nav = navFor(ME.role).map(([h, t]) => {
    if (h === 'sep') return `<div class="sep">${t}</div>`;
    const active = cur === h || (h !== '#/admin' && cur.startsWith(h + '/'));
    const n = h === '#/notifications' ? ME.unread : h === '#/messages' ? ME.dm_unread : 0;
    const count = n ? `<span class="pill-count">${n}</span>` : '';
    return `<a href="${h}" class="${active ? 'active' : ''}">${t}${count}</a>`;
  }).join('');
  return `<div class="shell">
    <aside class="side" id="side"><div class="brand">${ICON} StudyConnect</div><nav class="nav">${nav}</nav></aside>
    <div class="main">
      <header class="top">
        <button class="btn ghost menu-btn" data-act="toggle-menu" aria-label="Mở menu">☰</button>
        <div class="muted small tagline">Kết nối & thành lập nhóm học tập</div>
        <div class="who"><a href="#/profile"><b>${esc(ME.full_name)}</b></a> ${roleBadge(ME.role)}
          <button class="btn sm" data-act="logout">Đăng xuất</button></div>
      </header>
      <main class="content" id="content">${html}</main>
    </div></div>`;
}

const routes = [
  [/^#\/login$/, () => pageLogin(), { public: true }],
  [/^#\/register$/, () => pageRegister(), { public: true }],
  [/^#\/groups$/, () => pageGroups(), { roles: ['mentee', 'mentor'] }],
  [/^#\/my-groups$/, () => pageMyGroups(), { roles: ['mentee', 'mentor'] }],
  [/^#\/groups\/(\d+)(?:\/(\w+))?$/, (m) => pageGroup(+m[1], m[2] || 'chat'), {}],
  [/^#\/schedule$/, () => pageSchedule(), { roles: ['mentee', 'mentor'] }],
  [/^#\/mentors$/, () => pageMentors(), { roles: ['mentee', 'mentor'] }],
  [/^#\/approvals$/, () => pageApprovals(), { roles: ['mentor'] }],
  [/^#\/connections$/, () => pageConnections(), { roles: ['mentee', 'mentor'] }],
  [/^#\/messages(?:\/(\d+))?$/, (m) => pageMessages(m[1] ? +m[1] : null), { roles: ['mentee', 'mentor'] }],
  [/^#\/mentees$/, () => pageMentees(), { roles: ['mentor'] }],
  [/^#\/guides$/, () => pageGuides(), {}],
  [/^#\/guides\/(\d+)$/, (m) => pageGuide(+m[1]), {}],
  [/^#\/notifications$/, () => pageNotifications(), {}],
  [/^#\/profile$/, () => pageProfile(), {}],
  [/^#\/admin$/, () => pageAdminHome(), { roles: ['admin'] }],
  [/^#\/admin\/users$/, () => pageAdminUsers(), { roles: ['admin'] }],
  [/^#\/admin\/subjects$/, () => pageAdminSubjects(), { roles: ['admin'] }],
  [/^#\/admin\/groups$/, () => pageAdminGroups(), { roles: ['admin'] }],
  [/^#\/admin\/reports$/, () => pageAdminReports(), { roles: ['admin'] }],
  [/^#\/admin\/logs$/, () => pageAdminLogs(), { roles: ['admin'] }],
  [/^#\/admin\/moderation$/, () => pageAdminModeration(), { roles: ['admin'] }],
];
const home = () => (ME.role === 'admin' ? '#/admin' : '#/groups');

async function render() {
  clearInterval(pollTimer); pollTimer = null;
  closeModal();
  const hash = location.hash || '#/login';
  const found = routes.find(([re]) => re.test(hash.split('?')[0]));
  if (!found) { location.hash = ME ? home() : '#/login'; return; }
  const [re, fn, opt] = found;
  if (!opt.public && !ME) { location.hash = '#/login'; return; }
  if (opt.public && ME) { location.hash = home(); return; }
  if (ME && ME.must_change_password && hash !== '#/profile') { location.hash = '#/profile'; return; }
  if (opt.roles && !opt.roles.includes(ME.role)) {
    $('#app').innerHTML = shell(`<div class="card empty"><h2>Không có quyền truy cập</h2><p>Trang này không dành cho vai trò ${ROLE_LABEL[ME.role]}.</p></div>`);
    return;
  }
  if (!opt.public) { try { await refreshMe(); } catch { /* bỏ qua */ } if (!ME) { location.hash = '#/login'; return; } }
  try {
    const out = await fn(hash.split('?')[0].match(re));
    const html = typeof out === 'string' ? out : out.html;
    $('#app').innerHTML = opt.public ? html : shell(html);
    if (out && out.after) out.after();
  } catch (e) {
    if (ME) $('#app').innerHTML = shell(`<div class="card empty"><h2>Không thể tải trang</h2><p>${esc(e.message)}</p><a class="btn" href="${home()}">Về trang chính</a></div>`);
  }
}
async function refreshMe() { ME = (await api('GET', '/auth/me')).user; }
async function reload() { try { await refreshMe(); } catch { /* bỏ qua */ } render(); }

// ============ Đăng nhập / đăng ký ============
function authLayout(inner) {
  return `<div class="auth">
    <section class="auth-hero"><div class="brand" style="padding:0 0 1rem;font-size:1.3rem">${ICON} StudyConnect</div>
      <h1>Ôn tập cùng nhau, tiến bộ nhanh hơn.</h1>
      <p>Ứng dụng kết nối và thành lập nhóm học tập cho sinh viên.</p>
      <ul><li>Tìm & tạo nhóm theo môn học, thời gian</li><li>Chia sẻ tài liệu, thống nhất lịch học</li>
      <li>Mentor khóa trên duyệt thành viên & hướng dẫn nhóm</li><li>Gợi ý nhóm phù hợp với môn bạn quan tâm</li></ul></section>
    <section class="auth-form">${inner}</section></div>`;
}
async function pageLogin() {
  let cfg = { demo_admin: true };
  try { cfg = await fetch('/api/public/config').then((r) => r.json()); } catch { /* dùng mặc định */ }
  return authLayout(`<form class="card" data-form="login">
    <h2>Đăng nhập</h2>
    <div class="field"><label>Email</label><input type="email" name="email" required autocomplete="username"></div>
    <div class="field"><label>Mật khẩu</label><input type="password" name="password" required autocomplete="current-password"></div>
    <button class="btn primary" style="width:100%;justify-content:center">Đăng nhập</button>
    <p class="small muted" style="margin-top:.8rem">Chưa có tài khoản? <a href="#/register">Đăng ký</a></p>
    <div class="demo"><b>Tài khoản dùng thử</b> (điền sẵn):<br>
      <button type="button" class="btn sm" data-act="demo" data-email="mentee@studyconnect.local" data-pw="Mentee@123">Mentee</button>
      <button type="button" class="btn sm" data-act="demo" data-email="mentor@studyconnect.local" data-pw="Mentor@123">Mentor</button>
      ${cfg.demo_admin ? '<button type="button" class="btn sm" data-act="demo" data-email="admin@studyconnect.local" data-pw="Admin@123">Admin</button>' : ''}</div>
  </form>`);
}
async function pageRegister() {
  let subs = [];
  try { subs = await fetch('/api/public/subjects').then((r) => (r.ok ? r.json() : [])); } catch { /* bỏ qua */ }
  return authLayout(`<form class="card" data-form="register">
    <h2>Tạo tài khoản sinh viên</h2>
    <p class="small muted">Tài khoản mới là <b>Mentee</b>. Quyền <b>Mentor</b> chỉ do quản trị viên cấp.</p>
    <div class="field"><label>Họ tên</label><input type="text" name="full_name" required maxlength="80"></div>
    <div class="row"><div class="field" style="flex:1"><label>Mã sinh viên</label><input type="text" name="student_code" required maxlength="20"></div>
      <div class="field" style="flex:1"><label>Năm nhập học</label><input type="number" name="cohort" min="2000" max="${new Date().getFullYear()}" value="${new Date().getFullYear()}" required></div></div>
    <div class="field"><label>Email</label><input type="email" name="email" required maxlength="120"></div>
    <div class="field"><label>Mật khẩu <span class="hint">(≥ 8 ký tự, có chữ và số)</span></label><input type="password" name="password" required minlength="8" autocomplete="new-password"></div>
    <div class="field"><label>Nhập lại mật khẩu</label><input type="password" name="password2" required autocomplete="new-password"></div>
    ${subs.length ? `<div class="field"><label>Môn học quan tâm <span class="hint">(để gợi ý nhóm)</span></label>${subjectChecks([], subs)}</div>` : ''}
    <button class="btn primary" style="width:100%;justify-content:center">Đăng ký</button>
    <p class="small muted" style="margin-top:.8rem">Đã có tài khoản? <a href="#/login">Đăng nhập</a></p>
  </form>`);
}

// ============ Nhóm học tập ============
function joinButton(g) {
  if (ME.role !== 'mentee' || g.status !== 'active') return '';
  if (g.my_role) return `<a class="btn sm" href="#/groups/${g.id}">Vào nhóm</a>`;
  if (g.pending_request_id) return `<span class="row"><span class="badge warn">Chờ mentor duyệt</span><button class="btn sm ghost" data-act="cancel-join" data-id="${g.id}">Hủy</button></span>`;
  if (g.is_full) return '<button class="btn sm" disabled>Đã đầy</button>';
  if (!g.mentors) return '<button class="btn sm" disabled title="Nhóm chưa có mentor để duyệt">Chưa có mentor</button>';
  return `<button class="btn sm primary" data-act="join" data-id="${g.id}" data-name="${esc(g.name)}">Xin tham gia</button>`;
}
const GSTATUS = { pending: ['warn', 'Chờ admin duyệt'], rejected: ['danger', 'Bị từ chối'], hidden: ['danger', 'Đã bị ẩn'], active: ['ok', 'Đang hoạt động'] };
const gStatusBadge = (st) => `<span class="badge ${GSTATUS[st][0]}">${GSTATUS[st][1]}</span>`;
function groupCardHTML(g) {
  const pct = Math.min(100, Math.round((g.students / g.capacity) * 100));
  const mentorNames = (g.mentor_list || []).map((m) => esc(m.full_name) + (m.role === 'leader' ? ' (trưởng nhóm)' : '')).join(', ');
  return `<div class="card group-card">
    <div class="row between"><span class="subject">${esc(g.subject.code)} · ${esc(g.subject.name)}</span>
      ${g.status !== 'active' ? gStatusBadge(g.status) : `<span class="badge gray">${esc(g.semester)}</span>`}</div>
    <h3><a href="#/groups/${g.id}">${esc(g.name)}</a></h3>
    ${g.description ? `<p class="small muted">${esc(g.description.slice(0, 120))}${g.description.length > 120 ? '…' : ''}</p>` : ''}
    <div class="small">🕒 ${esc(g.schedule_note || 'Chưa có lịch cố định')}</div>
    <div class="small muted">GV: ${esc(g.lecturer)} · Người đề nghị: ${esc(g.creator.full_name)}</div>
    <div class="small">${mentorNames ? `<span class="badge mentor">Mentor</span> ${mentorNames}` : g.status === 'active' ? '<span class="badge danger">Chưa có mentor</span>' : ''}</div>
    ${g.why ? `<div class="why">✓ ${g.why.map(esc).join(' · ')}</div>` : ''}
    <div class="meter ${g.is_full ? 'full' : ''}"><span style="width:${pct}%"></span></div>
    <div class="foot"><span class="small"><b>${g.students}/${g.capacity}</b> thành viên</span>${joinButton(g)}</div>
  </div>`;
}
const CUR_Y = new Date().getFullYear();
/** Form đầy đủ: dùng khi đề nghị lập nhóm hoặc sửa nhóm chưa được duyệt */
function fullGroupForm(g = {}) {
  const [term, year] = (g.semester || '').split(' ');
  const years = [CUR_Y - 1, CUR_Y, CUR_Y + 1].map((y) => `${y}-${y + 1}`);
  return `<div class="notice">Nhóm mới sẽ được gửi tới <b>quản trị viên duyệt</b>. Khi duyệt, admin phân công mentor phụ trách — <b>mentor sẽ là trưởng nhóm</b> (quản lý nhóm, sửa thông tin, duyệt thành viên). Bạn là thành viên của nhóm.</div>
  <h3>Thông tin môn học</h3>
  <datalist id="subject-codes">${SUBJECTS.map((x) => `<option value="${esc(x.code)}">${esc(x.name)}</option>`).join('')}</datalist>
  <div class="row">
    <div class="field" style="flex:1;min-width:140px"><label>Mã môn *</label><input type="text" name="subject_code" list="subject-codes" value="${esc(g.subject?.code || '')}" required maxlength="20" placeholder="VD: CSC10012" data-subject-code></div>
    <div class="field" style="width:110px"><label>Số tín chỉ *</label><input type="number" name="credits" min="1" max="10" value="${g.subject?.credits || ''}" required></div></div>
  <div class="field"><label>Tên môn *</label><input type="text" name="subject_name" value="${esc(g.subject?.name || '')}" required maxlength="120"></div>
  <div class="row">
    <div class="field" style="flex:1"><label>Học kỳ *</label><select name="semester_term">${['HK1', 'HK2', 'HK3'].map((t) => `<option ${t === term ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
    <div class="field" style="flex:1"><label>Năm học *</label><select name="academic_year">${years.map((y) => `<option ${y === (year || `${CUR_Y}-${CUR_Y + 1}`) ? 'selected' : ''}>${y}</option>`).join('')}</select></div></div>
  <div class="row">
    <div class="field" style="flex:2;min-width:180px"><label>Giảng viên phụ trách *</label><input type="text" name="lecturer" value="${esc(g.lecturer || '')}" required maxlength="80"></div>
    <div class="field" style="flex:1;min-width:120px"><label>Lớp học phần</label><input type="text" name="course_class" value="${esc(g.course_class || '')}" maxlength="30" placeholder="VD: 25CTT1"></div></div>
  <h3>Thông tin nhóm</h3>
  <div class="field"><label>Tên nhóm *</label><input type="text" name="name" value="${esc(g.name || '')}" required maxlength="80"></div>
  <div class="field"><label>Mục tiêu / nội dung ôn tập * <span class="hint">(ít nhất 20 ký tự)</span></label><textarea name="description" required minlength="20" maxlength="1000">${esc(g.description || '')}</textarea></div>
  <div class="row">
    <div class="field" style="flex:1"><label>Sức chứa * <span class="hint">(2–12 SV)</span></label><input type="number" name="capacity" min="2" max="12" value="${g.capacity || 6}" required></div>
    <div class="field" style="flex:2"><label>Thời gian học * <span class="hint">(VD: Tối T3, T5 19:00–21:00)</span></label><input type="text" name="schedule_note" value="${esc(g.schedule_note || '')}" required maxlength="100"></div></div>
  ${g.id ? '' : `<div class="field"><label>Lớp đang học của bạn * <span class="hint">(VD: 25CTT2)</span></label><input type="text" name="class_name" required maxlength="20"></div>`}`;
}
/** Form rút gọn: nhóm đã duyệt — thông tin môn học bị khóa */
const activeGroupForm = (g) => `<p class="small muted">Thông tin môn học (${esc(g.subject.code)} · ${esc(g.subject.name)}) đã được admin duyệt nên không thể sửa.</p>
  <div class="field"><label>Tên nhóm</label><input type="text" name="name" value="${esc(g.name)}" required maxlength="80"></div>
  <div class="field"><label>Mục tiêu / nội dung ôn tập</label><textarea name="description" required minlength="20" maxlength="1000">${esc(g.description)}</textarea></div>
  <div class="row"><div class="field" style="flex:1"><label>Sức chứa <span class="hint">(2–12)</span></label><input type="number" name="capacity" min="2" max="12" value="${g.capacity}" required></div>
  <div class="field" style="flex:2"><label>Thời gian học</label><input type="text" name="schedule_note" value="${esc(g.schedule_note)}" required maxlength="100"></div></div>`;

async function pageGroups() {
  const p = new URLSearchParams(location.hash.split('?')[1] || '');
  const qs = new URLSearchParams();
  ['q', 'subject_id', 'time', 'has_slot'].forEach((k) => p.get(k) && qs.set(k, p.get(k)));
  const [groups, rec] = await Promise.all([api('GET', '/groups?' + qs), api('GET', '/groups/recommended').catch(() => [])]);
  const filtering = [...qs.keys()].length > 0;
  return `<div class="page-head"><div><h1>Tìm nhóm học tập</h1><p class="muted">Tìm theo môn học, thời gian, xem số thành viên và tham gia.</p></div>
      ${ME.role === 'mentee' ? '<button class="btn primary" data-act="create-group">+ Đề nghị lập nhóm</button>' : ''}</div>
    <form class="card filters" data-form="search">
      <input type="search" name="q" placeholder="Tên nhóm, mã môn, tên môn, giảng viên…" value="${esc(p.get('q') || '')}">
      <select name="subject_id">${subjectOptions(p.get('subject_id'), SUBJECTS, true)}</select>
      <input type="text" name="time" placeholder="Thời gian (VD: T3, tối)" value="${esc(p.get('time') || '')}">
      <div class="row"><label><input type="checkbox" name="has_slot" value="1" ${p.get('has_slot') ? 'checked' : ''}> Còn chỗ</label><button class="btn">Lọc</button></div>
    </form>
    ${!filtering && rec.length ? `<h2>Gợi ý cho bạn</h2><p class="small muted">Dựa trên môn bạn quan tâm (chỉnh trong Hồ sơ). Chỉ dùng thông tin công khai của nhóm.</p>
      <div class="grid" style="margin-bottom:1.5rem">${rec.map(groupCardHTML).join('')}</div>` : ''}
    <h2>${filtering ? `Kết quả (${groups.length})` : 'Tất cả nhóm'}</h2>
    ${groups.length ? `<div class="grid">${groups.map(groupCardHTML).join('')}</div>` : empty('Không có nhóm phù hợp. Hãy tạo nhóm mới!')}`;
}

async function pageMyGroups() {
  const groups = await api('GET', '/groups?mine=1');
  return `<div class="page-head"><h1>Nhóm của tôi</h1>${ME.role === 'mentee' ? '<button class="btn primary" data-act="create-group">+ Đề nghị lập nhóm</button>' : ''}</div>
    ${groups.length ? `<div class="grid">${groups.map(groupCardHTML).join('')}</div>` : empty(ME.role === 'mentor' ? 'Bạn chưa được phân công nhóm nào.' : 'Bạn chưa tham gia nhóm nào. <a href="#/groups">Tìm nhóm ngay</a>')}`;
}

async function pageGroup(id, tab) {
  const g = await api('GET', `/groups/${id}`);
  const isMember = !!g.my_role;
  const isLeader = g.my_role === 'leader';                 // trưởng nhóm = mentor phụ trách
  const isMentor = isLeader || g.my_role === 'mentor';     // mọi mentor của nhóm
  const isCreator = g.creator.id === ME.id;
  const tabs = [['chat', 'Thảo luận'], ['docs', 'Tài liệu'], ['avail', 'Lịch rảnh'], ['schedule', 'Lịch học'], ['topics', 'Chủ đề ôn tập'], ['members', 'Thành viên']];
  if (isMentor) tabs.push(['requests', `Yêu cầu tham gia${g.pending_requests ? ` (${g.pending_requests})` : ''}`]);
  if (!tabs.some((t) => t[0] === tab)) tab = 'chat';
  const mentorNames = (g.mentor_list || []).map((m) => esc(m.full_name)).join(', ');

  const statusNote = g.status === 'pending' ? '<div class="notice">Nhóm đang <b>chờ quản trị viên duyệt</b>. Sau khi được duyệt và phân công mentor, các bạn khác mới tìm thấy và xin vào nhóm.</div>'
    : g.status === 'rejected' ? `<div class="notice" style="border-color:var(--danger);background:var(--danger-soft)"><b>Đề nghị bị từ chối.</b> ${esc(g.admin_note || '')}<br>Bạn có thể hủy đề nghị này và gửi một đề nghị mới với thông tin đầy đủ hơn.</div>` : '';
  const head = `${statusNote}<div class="card">
    <div class="row between"><span class="badge">${esc(g.subject.code)} · ${esc(g.subject.name)} · ${g.subject.credits} TC</span>${gStatusBadge(g.status)}</div>
    <h1 style="margin-top:.5rem">${esc(g.name)}</h1>
    ${g.description ? `<p class="pre">${esc(g.description)}</p>` : ''}
    <div class="row small muted"><span>📘 ${esc(g.semester)}</span><span>· GV: ${esc(g.lecturer)}</span>${g.course_class ? `<span>· Lớp HP: ${esc(g.course_class)}</span>` : ''}</div>
    <div class="row small muted"><span>🕒 ${esc(g.schedule_note || 'Chưa có lịch cố định')}</span><span>· Trưởng nhóm: ${g.leader ? `<b>${esc(g.leader.full_name)}</b> (mentor)` : '<b style="color:var(--danger)">chưa có</b>'}</span><span>· Người đề nghị: ${esc(g.creator.full_name)}</span>
      <span>· <b>${g.students}/${g.capacity}</b> thành viên</span><span>· Mentor: ${mentorNames || '<b style="color:var(--danger)">chưa có</b>'}</span></div>
    <div class="row" style="margin-top:.8rem">
      ${!isMember ? joinButton(g) : `<span>Vai trò của bạn: ${gRoleBadge(g.my_role)}</span>`}
      ${isMember && !isLeader && g.status === 'active' ? `<button class="btn sm danger" data-act="leave" data-id="${g.id}">Rời nhóm</button>` : ''}
      ${(isLeader || ME.role === 'admin') && (g.status === 'active' || g.status === 'hidden') ? `<button class="btn sm" data-act="edit-group" data-id="${g.id}">Sửa nhóm</button>` : ''}
      ${isLeader || ME.role === 'admin' ? `<button class="btn sm danger" data-act="delete-group" data-id="${g.id}">${g.status === 'active' ? 'Giải tán nhóm' : 'Xóa'}</button>`
        : isCreator && (g.status === 'pending' || g.status === 'rejected') ? `<button class="btn sm danger" data-act="delete-group" data-id="${g.id}">Hủy đề nghị</button>` : ''}
      ${ME.role !== 'admin' && !isLeader && g.status === 'active' ? `<button class="btn sm ghost" data-act="report" data-type="group" data-id="${g.id}">⚑ Báo cáo</button>` : ''}
    </div></div>`;
  window.__group = g;
  if (g.status !== 'active') return head + (ME.role === 'admin' && g.members ? membersTable(g, false, false) : '');

  if (!isMember) {
    const adminMembers = ME.role === 'admin' && g.members ? membersTable(g, false, false) : '';
    return head + `<div class="card empty">🔒 Thảo luận, tài liệu và lịch học chỉ dành cho thành viên nhóm.${ME.role === 'admin' ? '<br><span class="small">Quản trị viên chỉ xem nội dung riêng của nhóm qua báo cáo vi phạm.</span>' : ''}</div>${adminMembers}`;
  }
  const tabBar = `<div class="tabs">${tabs.map(([k, t]) => `<a href="#/groups/${id}/${k}" class="${k === tab ? 'active' : ''}">${t}</a>`).join('')}</div>`;
  let body = '', after;
  if (tab === 'chat') {
    body = `<div class="card"><div class="chat" id="chat"></div>
      <p class="small muted" style="margin:.5rem 0 0">Tin nhắn có ngôn từ tục tĩu, xúc phạm sẽ bị chặn. Vi phạm 3 lần trong 24 giờ sẽ bị tạm khóa nhắn tin 30 phút.</p>
      <form class="chat-form" data-form="message" data-id="${id}"><textarea name="content" placeholder="Nhập tin nhắn… (Enter để gửi, Shift+Enter xuống dòng)" maxlength="2000" required></textarea><button class="btn primary">Gửi</button></form></div>`;
    after = () => { loadChat(id, true); pollTimer = setInterval(() => loadChat(id), 4000); };
  } else if (tab === 'docs') {
    const docs = await api('GET', `/groups/${id}/documents`);
    body = `<div class="card"><form data-form="upload" data-id="${id}" class="row">
        <input type="text" name="title" placeholder="Tiêu đề tài liệu (không bắt buộc)" maxlength="150" style="flex:2;min-width:200px">
        <input type="file" name="file" required style="flex:2">
        <button class="btn primary">Tải lên</button></form>
        <p class="small muted" style="margin-top:.5rem">Tối đa 10MB. Định dạng: pdf, doc(x), ppt(x), xls(x), txt, md, zip, ảnh, mã nguồn.</p></div>
      <div class="card table-wrap">${docs.length ? `<table><tr><th>Tài liệu</th><th>Người chia sẻ</th><th>Kích thước</th><th>Ngày</th><th></th></tr>
        ${docs.map((d) => `<tr><td><b>${esc(d.title)}</b><div class="small muted">${esc(d.original_name)}</div></td><td>${esc(d.full_name)}</td><td>${size(d.size)}</td><td class="small">${fmt(d.created_at)}</td>
          <td class="row"><a class="btn sm" href="/api/documents/${d.id}/download">Tải về</a>
          ${d.user_id === ME.id || isMentor ? `<button class="btn sm danger" data-act="delete-doc" data-id="${d.id}">Xóa</button>` : ''}
          ${d.user_id !== ME.id ? `<button class="btn sm ghost" data-act="report" data-type="document" data-id="${d.id}">⚑</button>` : ''}</td></tr>`).join('')}</table>` : empty('Chưa có tài liệu nào.')}</div>`;
  } else if (tab === 'schedule') {
    const ss = await api('GET', `/groups/${id}/sessions`);
    const canCreate = isMentor;
    body = `${canCreate ? `<div class="card"><h3>Thêm buổi học</h3><form data-form="session" data-id="${id}">
        <div class="field"><label>Chủ đề</label><input type="text" name="title" required maxlength="120" placeholder="VD: Ôn chương con trỏ" value="${esc(new URLSearchParams(location.hash.split('?')[1] || '').get('topic') || '')}"></div>
        <div class="row"><div class="field" style="flex:1"><label>Bắt đầu</label><input type="datetime-local" name="start_at" required value="${esc(qp('start'))}"></div>
        <div class="field" style="flex:1"><label>Kết thúc</label><input type="datetime-local" name="end_at" required value="${esc(qp('end'))}"></div></div>
        <div class="field"><label>Địa điểm / link họp</label><input type="text" name="location" maxlength="200" placeholder="Phòng I.82 hoặc link Google Meet"></div>
        <button class="btn primary">Tạo lịch</button></form></div>` : '<p class="small muted">Mentor của nhóm sẽ tạo lịch học.</p>'}
      <div class="card">${ss.length ? ss.map((s) => `<div class="row between" style="padding:.5rem 0;border-bottom:1px solid var(--line)">
        <div><b>${esc(s.title)}</b><div class="small muted">${fmtDay(s.start_at)}, ${fmtTime(s.start_at)}–${fmtTime(s.end_at)}${s.location ? ' · ' + esc(s.location) : ''} · tạo bởi ${esc(s.creator || '')}</div></div>
        ${isMentor ? `<button class="btn sm danger" data-act="delete-session" data-id="${s.id}">Xóa</button>` : ''}</div>`).join('') : empty('Chưa có buổi học nào sắp tới.')}</div>`;
  } else if (tab === 'avail') {
    const [av, mine] = await Promise.all([api('GET', `/groups/${id}/availability`), api('GET', '/me/availability')]);
    window.__av = av;
    const set = av.members.filter((m) => m.has_set);
    const missing = av.members.filter((m) => !m.has_set);
    const sug = av.suggestions.map((x, i) => {
      const st = toLocalInput(nextOccurrence(x.day, x.start)), en = toLocalInput(nextOccurrence(x.day, x.start, x.end - x.start));
      return `<div class="row between" style="padding:.55rem 0;border-bottom:1px solid var(--line)">
        <div><span class="badge ok">Đề xuất ${i + 1}</span> <b>${DAY_NAME[x.day]}, ${x.start}:00–${x.end}:00</b>
          <div class="small muted">${x.students}/${x.totalStudents} sinh viên rảnh · ${x.mentorFree ? '<span style="color:var(--mentor)">★ có mentor rảnh</span>' : 'chưa có mentor rảnh'}</div></div>
        ${isMentor ? `<a class="btn sm primary" href="#/groups/${id}/schedule?start=${encodeURIComponent(st)}&end=${encodeURIComponent(en)}">Lên lịch buổi học</a>` : ''}</div>`;
    }).join('');
    body = `${mine.updated_at ? '' : '<div class="notice"><b>Bạn chưa chọn lịch rảnh.</b> Tô các ô bạn rảnh ở bảng "Lịch rảnh của bạn" bên dưới rồi bấm Lưu để cả nhóm dễ chốt giờ học.</div>'}
      <div class="card"><h3>Khung giờ đề xuất</h3>
        <p class="small muted">Tính từ lịch rảnh của ${set.length}/${av.members.length} thành viên đã điền: ưu tiên khung 2–3 giờ liền có nhiều sinh viên rảnh nhất và có mentor.</p>
        ${sug || empty('Chưa đủ dữ liệu để đề xuất — hãy nhắc mọi người điền lịch rảnh.')}</div>
      <div class="card"><div class="row between"><h3 style="margin:0">Lịch rảnh của cả nhóm</h3>${availLegend(set.length)}</div>
        <p class="small muted">Ô càng đậm càng nhiều người rảnh · ★ = có mentor rảnh. Bấm vào một ô để xem ai rảnh.</p>
        ${availGrid('heat', { members: set })}
        <div id="av-detail" class="small" style="margin-top:.6rem"></div>
        ${missing.length ? `<p class="small muted" style="margin-top:.6rem">Chưa điền lịch rảnh: ${missing.map((m) => esc(m.full_name)).join(', ')}</p>` : ''}</div>
      <div class="card"><h3>Lịch rảnh của bạn</h3><p class="small muted">Nhấn giữ rồi kéo (hoặc vuốt trên điện thoại) để tô nhiều ô cùng lúc. Lịch này dùng chung cho mọi nhóm bạn tham gia.</p>
        ${availGrid('edit', { slots: mine.slots })}
        <div class="row" style="margin-top:.7rem"><button class="btn primary" data-act="av-save">Lưu lịch rảnh</button><button class="btn" data-act="av-clear">Xóa hết</button>
        <span class="small muted">${mine.updated_at ? 'Cập nhật ' + fmt(mine.updated_at) : ''}</span></div></div>`;
  } else if (tab === 'topics') {
    const [sug, tp] = await Promise.all([api('GET', `/groups/${id}/topics`), api('GET', `/subjects/${g.subject.id}/topics`)]);
    const planLink = (t) => isMentor ? `<a class="btn sm primary" href="#/groups/${id}/schedule?topic=${encodeURIComponent(t.title)}">Lên lịch</a>` : '';
    body = `<div class="card"><h3>Gợi ý chủ đề tiếp theo</h3>
        <p class="small muted">Hệ thống so sánh danh sách chủ đề của môn ${esc(g.subject.name)} với các buổi học nhóm đã lên lịch để gợi ý chủ đề chưa ôn.</p>
        ${sug.next.length ? sug.next.map((t, i) => `<div class="row between" style="padding:.5rem 0;border-bottom:1px solid var(--line)">
          <div><span class="badge ok">Gợi ý ${i + 1}</span> <b>${esc(t.title)}</b>${t.description ? `<div class="small muted">${esc(t.description)}</div>` : ''}</div>${planLink(t)}</div>`).join('')
          : empty(sug.all.length ? '🎉 Nhóm đã lên lịch cho tất cả chủ đề của môn.' : 'Môn này chưa có danh sách chủ đề.')}</div>
      <div class="card"><h3>Tất cả chủ đề của môn</h3>
        ${sug.all.length ? `<table>${sug.all.map((t) => `<tr><td style="width:40px">${t.position}</td><td>${esc(t.title)}</td>
          <td>${t.covered ? '<span class="badge ok">✓ Đã có buổi học</span>' : '<span class="badge gray">Chưa học</span>'}</td>
          <td class="row">${tp.can_manage ? `<button class="btn sm ghost" data-act="topic-del" data-id="${t.id}" title="Xóa">✕</button>` : ''}</td></tr>`).join('')}</table>` : ''}
        ${tp.can_manage ? `<form data-form="topic-add" data-sid="${g.subject.id}" class="row" style="margin-top:.8rem">
          <input type="text" name="title" required maxlength="100" placeholder="Thêm chủ đề cho môn (VD: Con trỏ hàm)" style="flex:1;min-width:220px"><button class="btn">Thêm chủ đề</button></form>`
          : '<p class="small muted" style="margin-top:.6rem">Mentor hướng dẫn môn này có thể bổ sung chủ đề.</p>'}</div>`;
  } else if (tab === 'members') {
    body = membersTable(g, isLeader, isMentor);
  } else if (tab === 'requests') {
    const reqs = await api('GET', `/groups/${id}/requests`);
    body = `      <div class="card table-wrap">${reqs.length ? requestRows(reqs, isMentor) : empty('Không có yêu cầu nào đang chờ.')}</div>`;
  }
  return { html: head + tabBar + body, after };
}
function membersTable(g, isLeader, isMentor) {
  const canKick = isMentor;
  return `<div class="card table-wrap"><table><tr><th>Thành viên</th><th>Vai trò</th><th>Lớp</th><th>Khóa</th><th>Tham gia</th><th></th></tr>
    ${(g.members || []).map((m) => `<tr><td>${esc(m.full_name)}${m.id === ME.id ? ' <span class="muted small">(bạn)</span>' : ''}</td><td>${gRoleBadge(m.role)}</td><td>${esc(m.class_name || '—')}</td><td>${m.cohort}</td><td class="small">${fmt(m.joined_at)}</td>
      <td class="row">${isLeader && m.role === 'mentor' ? `<button class="btn sm" data-act="transfer" data-gid="${g.id}" data-id="${m.id}">Chuyển quyền trưởng nhóm</button>` : ''}
        ${canKick && m.role === 'member' ? `<button class="btn sm danger" data-act="kick" data-gid="${g.id}" data-id="${m.id}">Mời rời nhóm</button>` : ''}
        ${m.id !== ME.id && ME.role !== 'admin' ? `<a class="btn sm" href="#/messages/${m.id}">💬 Nhắn tin</a><button class="btn sm ghost" data-act="report" data-type="user" data-id="${m.id}">⚑</button>` : ''}</td></tr>`).join('')}</table></div>`;
}
function requestRows(reqs, canDecide, showGroup = false) {
  return `<table><tr><th>Người xin</th>${showGroup ? '<th>Nhóm</th>' : ''}<th>Lớp đang học</th><th>Lời nhắn</th><th>Ngày</th><th></th></tr>${reqs.map((r) => `<tr>
    <td><b>${esc(r.full_name)}</b><div class="small muted">MSSV ${esc(r.student_code)} · khóa ${r.cohort}</div></td>
    ${showGroup ? `<td><a href="#/groups/${r.group_id}">${esc(r.group_name)}</a><div class="small muted">${esc(r.subject_name)} · ${r.students}/${r.capacity}</div></td>` : ''}
    <td><span class="badge">${esc(r.class_name)}</span></td><td class="pre">${esc(r.message || '—')}</td><td class="small">${fmt(r.created_at)}</td>
    <td class="row">${canDecide ? `<button class="btn sm primary" data-act="req" data-gid="${r.group_id}" data-id="${r.id}" data-action="approve">Duyệt</button>
    <button class="btn sm danger" data-act="req" data-gid="${r.group_id}" data-id="${r.id}" data-action="reject">Từ chối</button>` : '<span class="badge warn">Chờ mentor</span>'}</td></tr>`).join('')}</table>`;
}
async function pageApprovals() {
  const reqs = await api('GET', '/my/join-requests');
  return `<div class="page-head"><div><h1>Duyệt thành viên</h1><p class="muted">Yêu cầu xin vào các nhóm bạn đang làm mentor. Kiểm tra lớp đang học trước khi duyệt.</p></div></div>
    <div class="card table-wrap">${reqs.length ? requestRows(reqs, true, true) : empty('Không có yêu cầu nào đang chờ duyệt.')}</div>`;
}
// ============ Lịch rảnh (bảng tô theo tuần) ============
const AV_DAYS = [1, 2, 3, 4, 5, 6, 7];
const AV_HOURS = Array.from({ length: 15 }, (_, i) => 7 + i);
const DAY_SHORT = { 1: 'T2', 2: 'T3', 3: 'T4', 4: 'T5', 5: 'T6', 6: 'T7', 7: 'CN' };
const DAY_NAME = { 1: 'Thứ 2', 2: 'Thứ 3', 3: 'Thứ 4', 4: 'Thứ 5', 5: 'Thứ 6', 6: 'Thứ 7', 7: 'Chủ nhật' };
const qp = (k) => new URLSearchParams(location.hash.split('?')[1] || '').get(k) || '';
/** Lần gần nhất sắp tới của (thứ, giờ) theo giờ máy người dùng; day: 1=T2..7=CN */
function nextOccurrence(day, hour, addHours = 0) {
  const now = new Date();
  const d = new Date(now); d.setHours(hour, 0, 0, 0);
  const target = day % 7; // JS: 0=CN
  let diff = (target - now.getDay() + 7) % 7;
  if (diff === 0 && d <= now) diff = 7;
  d.setDate(d.getDate() + diff);
  d.setHours(d.getHours() + addHours);
  return d;
}
const toLocalInput = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const heatColor = (ratio) => (ratio <= 0 ? '#f1f4f9' : `hsl(145, ${45 + ratio * 20}%, ${92 - ratio * 50}%)`);
function availLegend(n) {
  if (!n) return '';
  const steps = [...new Set([0, Math.ceil(n / 3), Math.ceil((2 * n) / 3), n])];
  return `<div class="row small">${steps.map((k) => `<span class="row" style="gap:.25rem"><span class="av-swatch" style="background:${heatColor(k / n)}"></span>${k}</span>`).join('')}<span class="muted">người rảnh</span></div>`;
}
function availGrid(mode, { slots = [], members = [] }) {
  const mine = new Set(slots);
  const mentorRole = (r) => r === 'leader' || r === 'mentor';
  let cells = '<div class="av-corner"></div>' + AV_DAYS.map((d) => `<div class="av-head">${DAY_SHORT[d]}</div>`).join('');
  for (const h of AV_HOURS) {
    cells += `<div class="av-hour">${h}h</div>`;
    for (const d of AV_DAYS) {
      const key = `${d}-${h}`;
      if (mode === 'edit') {
        cells += `<div class="av-cell ${mine.has(key) ? 'on' : ''}" data-slot="${key}" title="${DAY_NAME[d]} ${h}:00–${h + 1}:00"></div>`;
      } else {
        const free = members.filter((m) => m.slots.includes(key));
        const mentor = free.some((m) => mentorRole(m.role));
        const ratio = members.length ? free.length / members.length : 0;
        cells += `<div class="av-cell heat" data-act="av-cell" data-slot="${key}" style="background:${heatColor(ratio)};color:${ratio > 0.6 ? '#fff' : 'var(--ink)'}"
          title="${DAY_NAME[d]} ${h}:00 · ${free.length}/${members.length} rảnh">${free.length || ''}${mentor ? '<span class="av-star">★</span>' : ''}</div>`;
      }
    }
  }
  return `<div class="av-grid ${mode}" data-av="${mode}">${cells}</div>`;
}
// Tô bằng kéo chuột / vuốt (pointer events): ô đầu tiên quyết định đang "tô" hay "xóa"
let avDrag = null;
document.addEventListener('pointerdown', (e) => {
  const cell = e.target.closest('.av-grid[data-av=edit] .av-cell');
  if (!cell) return;
  e.preventDefault();
  avDrag = { on: !cell.classList.contains('on'), grid: cell.parentElement };
  cell.classList.toggle('on', avDrag.on);
});
document.addEventListener('pointermove', (e) => {
  if (!avDrag) return;
  const el = document.elementFromPoint(e.clientX, e.clientY);
  const cell = el && el.closest('.av-cell');
  if (cell && cell.parentElement === avDrag.grid) cell.classList.toggle('on', avDrag.on);
});
['pointerup', 'pointercancel'].forEach((ev) => document.addEventListener(ev, () => { avDrag = null; }));

let lastChatSig = '';
async function loadChat(id, force) {
  const box = $('#chat');
  if (!box) return;
  let msgs;
  try { msgs = await api('GET', `/groups/${id}/messages`); } catch (e) { clearInterval(pollTimer); toast(e.message, 'err'); return; }
  const sig = msgs.map((m) => m.id + ':' + m.is_deleted).join(',');
  if (!force && sig === lastChatSig) return;
  lastChatSig = sig;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  const isLeader = ['leader', 'mentor'].includes(window.__group?.my_role); // mentor của nhóm được xóa tin
  box.innerHTML = msgs.length ? msgs.map((m) => `<div class="msg ${m.user_id === ME.id ? 'me' : ''} ${m.is_deleted ? 'deleted' : ''}">
    <div class="meta"><b>${esc(m.full_name)}</b>${m.group_role === 'mentor' ? '<span class="badge mentor">Mentor</span>' : m.group_role === 'leader' ? '<span class="badge mentor">Trưởng nhóm · Mentor</span>' : ''}<span>${fmt(m.created_at)}</span>
      ${!m.is_deleted && (m.user_id === ME.id || isLeader) ? `<button class="btn ghost" data-act="delete-msg" data-id="${m.id}" title="Xóa">✕</button>` : ''}
      ${!m.is_deleted && m.user_id !== ME.id ? `<button class="btn ghost" data-act="report" data-type="message" data-id="${m.id}" title="Báo cáo">⚑</button>` : ''}</div>
    <div class="bubble">${m.is_deleted ? 'Tin nhắn đã bị xóa' : esc(m.content)}</div></div>`).join('') : empty('Chưa có tin nhắn. Hãy chào cả nhóm!');
  if (force || atBottom) box.scrollTop = box.scrollHeight;
}

async function pageSchedule() {
  const ss = await api('GET', '/my/schedule');
  return `<div class="page-head"><h1>Lịch học của tôi</h1></div><div class="card">${ss.length ? ss.map((s) => `<div style="padding:.6rem 0;border-bottom:1px solid var(--line)">
    <div class="row between"><b>${esc(s.title)}</b><a class="small" href="#/groups/${s.group_id}/schedule">${esc(s.group_name)}</a></div>
    <div class="small muted">${fmtDay(s.start_at)}, ${fmtTime(s.start_at)}–${fmtTime(s.end_at)}${s.location ? ' · ' + esc(s.location) : ''}</div></div>`).join('') : empty('Không có buổi học sắp tới trong các nhóm của bạn.')}</div>`;
}

// ============ Mentor & kết nối ============
async function pageMentors() {
  const p = new URLSearchParams(location.hash.split('?')[1] || '');
  const sid = p.get('subject_id') || '';
  const mentors = await api('GET', '/mentors' + (sid ? `?subject_id=${encodeURIComponent(sid)}` : ''));
  window.__mentors = mentors;
  return `<div class="page-head"><div><h1>${ME.role === 'mentor' ? 'Các mentor' : 'Kết nối anh chị khóa trên'}</h1>
      <p class="muted">Mentor là sinh viên khóa trên đã được quản trị viên xác minh.</p></div></div>
    <form class="card row" data-form="mentor-filter"><select name="subject_id" style="max-width:320px">${subjectOptions(sid, SUBJECTS, true)}</select><button class="btn">Lọc</button></form>
    <div class="grid" style="margin-top:1rem">${mentors.length ? mentors.map((m) => `<div class="card group-card">
      <div class="row between"><h3 style="margin:0">${esc(m.full_name)}</h3><span class="badge mentor">Khóa ${m.cohort}</span></div>
      <p class="small">${esc(m.bio || 'Chưa có giới thiệu.')}</p>
      <div class="row">${m.subjects.map((s) => `<span class="badge gray">${esc(s.name)}</span>`).join('')}</div>
      <div class="small muted">${m.groups_count} nhóm đang hướng dẫn · ${m.guides_count} bài hướng dẫn</div>
      <div class="foot"><span></span>${ME.role === 'mentee' ? `<button class="btn sm primary" data-act="mentor-request" data-id="${m.id}">Gửi yêu cầu kết nối</button>` : ''}</div>
    </div>`).join('') : empty('Chưa có mentor cho môn này.')}</div>`;
}

async function pageConnections() {
  const list = await api('GET', '/mentor-requests');
  const isMentor = ME.role === 'mentor';
  const received = list.filter((r) => r.status === 'pending' && r.direction === 'received');
  const sent = list.filter((r) => r.status === 'pending' && r.direction === 'sent');
  const active = list.filter((r) => r.status === 'accepted');
  const history = list.filter((r) => !['pending', 'accepted'].includes(r.status));
  const who = (r) => `<b>${esc(r.other.full_name)}</b> <span class="small muted">${isMentor ? `(mentee, khóa ${r.mentee_cohort})` : `(mentor, khóa ${r.mentor_cohort})`}</span>`;
  const meta = (r) => `<div class="small muted">Môn: ${esc(r.subject_name)}${r.group_name ? ' · Nhóm: ' + esc(r.group_name) : ''} · ${fmt(r.created_at)}</div>`;
  const card = (r, actions) => `<div class="card"><div class="row between"><div>${who(r)}${meta(r)}</div>${statusBadge(r.status)}</div>
    <p class="pre" style="margin-top:.5rem">${esc(r.message)}</p>
    ${r.reply ? `<div class="notice" style="border-color:var(--mentor);background:var(--mentor-soft)"><b>Phản hồi:</b><div class="pre">${esc(r.reply)}</div></div>` : ''}
    ${actions ? `<div class="row">${actions}</div>` : ''}</div>`;
  const section = (title, items, render, emptyText) => `<h2 style="margin-top:1.4rem">${title} <span class="badge gray">${items.length}</span></h2>${items.length ? items.map(render).join('') : `<p class="small muted">${emptyText}</p>`}`;
  return `<div class="page-head"><div><h1>${isMentor ? 'Kết nối với mentee' : 'Kết nối của tôi'}</h1>
      <p class="muted">${isMentor ? 'Mentee có thể gửi yêu cầu cho bạn, hoặc bạn chủ động mời mentee ở trang "Mentee của tôi".' : 'Bạn có thể gửi yêu cầu cho mentor, và mentor của nhóm cũng có thể mời bạn kết nối.'} Đã kết nối thì nhắn tin riêng được.</p></div>
      <a class="btn primary" href="${isMentor ? '#/mentees' : '#/mentors'}">${isMentor ? 'Mời mentee' : 'Tìm mentor'}</a></div>
    ${section('Lời mời nhận được', received, (r) => card(r, `<button class="btn sm primary" data-act="mreq-respond" data-id="${r.id}" data-action="accept">Chấp nhận</button>
      <button class="btn sm danger" data-act="mreq-respond" data-id="${r.id}" data-action="decline">Từ chối</button>`), 'Không có lời mời nào đang chờ bạn.')}
    ${section('Đang kết nối', active, (r) => card(r, `<a class="btn sm primary" href="#/messages/${r.other.id}">💬 Nhắn tin</a>
      <button class="btn sm danger" data-act="mreq-end" data-id="${r.id}">Kết thúc kết nối</button>`), 'Chưa có kết nối nào.')}
    ${section('Đã gửi, đang chờ', sent, (r) => card(r, `<button class="btn sm" data-act="mreq-cancel" data-id="${r.id}">Hủy lời mời</button>`), 'Không có lời mời nào bạn đã gửi đang chờ.')}
    ${history.length ? section('Lịch sử', history, (r) => card(r, ''), '') : ''}`;
}

async function pageMentees() {
  const d = await api('GET', '/mentees');
  window.__mentees = d.mentees; window.__mySubjects = d.subjects;
  const st = { none: '<span class="badge gray">Chưa kết nối</span>', invited: '<span class="badge warn">Đã mời, chờ phản hồi</span>', requested: '<span class="badge warn">Mentee đã gửi yêu cầu</span>', connected: '<span class="badge ok">Đã kết nối</span>' };
  return `<div class="page-head"><div><h1>Mentee của tôi</h1><p class="muted">Sinh viên trong các nhóm bạn hướng dẫn. Bạn có thể nhắn tin riêng hoặc mời kết nối để hỗ trợ lâu dài (kể cả sau khi nhóm kết thúc).</p></div></div>
    <div class="card table-wrap">${d.mentees.length ? `<table><tr><th>Mentee</th><th>Lớp</th><th>Nhóm</th><th>Kết nối</th><th></th></tr>
      ${d.mentees.map((x) => `<tr><td><b>${esc(x.full_name)}</b><div class="small muted">Khóa ${x.cohort}</div></td><td>${esc(x.class_name || '—')}</td>
        <td><a href="#/groups/${x.group_id}">${esc(x.group_name)}</a><div class="small muted">${esc(x.subject_name)}</div></td><td>${st[x.connection]}</td>
        <td class="row"><a class="btn sm" href="#/messages/${x.id}">💬 Nhắn tin</a>
          ${x.connection === 'none' ? `<button class="btn sm primary" data-act="mentor-invite" data-id="${x.id}">Mời kết nối</button>` : x.connection === 'requested' ? '<a class="btn sm" href="#/connections">Xem yêu cầu</a>' : ''}</td></tr>`).join('')}</table>`
      : empty('Chưa có mentee nào trong các nhóm bạn hướng dẫn.')}</div>`;
}

// ============ Tin nhắn riêng ============
async function pageMessages(withId) {
  // Tải cuộc trò chuyện trước (đánh dấu đã đọc) rồi mới tải danh sách, để số tin chưa đọc chính xác
  const conv = withId ? await api('GET', `/dm/${withId}`) : null;
  const contacts = await api('GET', '/dm');
  if (withId) ME.dm_unread = contacts.reduce((n, c) => n + c.unread, 0);
  window.__dmWith = withId;
  const list = contacts.length ? contacts.map((c) => `<a class="dm-contact ${c.id === withId ? 'active' : ''}" href="#/messages/${c.id}">
      <div class="row between"><b>${esc(c.full_name)}</b>${c.unread ? `<span class="pill-count">${c.unread}</span>` : ''}</div>
      <div class="small muted">${roleBadge(c.role)} ${c.connected ? '· Đã kết nối' : c.same_group ? '· Cùng nhóm' : ''}${c.blocked ? ' · <span style="color:var(--danger)">Đã chặn</span>' : ''}</div>
      ${c.last ? `<div class="small muted dm-last">${c.last.mine ? 'Bạn: ' : ''}${esc(c.last.content)}</div>` : ''}</a>`).join('')
    : `<p class="small muted" style="padding:1rem">Chưa có ai để nhắn. Bạn nhắn tin được với ${ME.role === 'mentee' ? 'mentor đã kết nối' : 'mentee đã kết nối'} hoặc thành viên cùng nhóm.</p>`;
  let right = '<div class="empty">Chọn một người ở danh sách bên trái để nhắn tin.</div>';
  let after;
  if (conv) {
    right = `<div class="row between" style="padding-bottom:.6rem;border-bottom:1px solid var(--line);margin-bottom:.6rem">
        <div><b>${esc(conv.user.full_name)}</b> ${roleBadge(conv.user.role)} <span class="small muted">khóa ${conv.user.cohort}</span></div>
        <button class="btn sm ${conv.blocked ? '' : 'danger'}" data-act="dm-block" data-id="${withId}" data-blocked="${conv.blocked ? 1 : 0}">${conv.blocked ? 'Bỏ chặn' : 'Chặn'}</button></div>
      <div class="chat" id="dm-box" style="height:380px"></div>
      ${conv.can_send ? `<p class="small muted" style="margin:.5rem 0 0">Tin nhắn và file chỉ hai bạn xem được. File tối đa 10MB (pdf, Word, PowerPoint, Excel, ảnh, zip, mã nguồn…). Ngôn từ không phù hợp sẽ bị chặn.</p>
        <div id="dm-file-chip" class="dm-chip" hidden></div>
        <form class="chat-form" data-form="dm" data-id="${withId}">
          <label class="btn dm-attach" title="Gửi file (tối đa 10MB)">📎<input type="file" name="file" hidden data-dm-file
            accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.md,.zip,.png,.jpg,.jpeg,.c,.cpp,.h,.py,.java"></label>
          <textarea name="content" placeholder="Nhập tin nhắn… (Enter để gửi)" maxlength="2000"></textarea><button class="btn primary">Gửi</button></form>`
        : `<div class="notice" style="margin-top:.6rem">${esc(conv.reason)}</div>`}`;
    after = () => { renderDm(conv, true); pollTimer = setInterval(() => loadDm(withId), 4000); };
  }
  return { html: `<div class="page-head"><h1>Tin nhắn riêng</h1></div><div class="dm-wrap"><div class="card dm-list">${list}</div><div class="card dm-main">${right}</div></div>`, after };
}
let lastDmSig = '';
const FILE_ICON = { pdf: '📕', doc: '📘', docx: '📘', ppt: '📙', pptx: '📙', xls: '📗', xlsx: '📗', zip: '🗜️', txt: '📄', md: '📄' };
function dmFile(m) {
  const url = `/api/dm/files/${m.id}`;
  if (m.is_image) return `<a href="${url}" title="Tải ảnh"><img class="dm-img" src="${url}?inline=1" alt="${esc(m.file_name)}" loading="lazy"></a>`;
  const ext = m.file_name.split('.').pop().toLowerCase();
  return `<a class="dm-file" href="${url}"><span class="dm-file-ic">${FILE_ICON[ext] || '💾'}</span><span><b>${esc(m.file_name)}</b><br><span class="small muted">${size(m.file_size)} · Tải về</span></span></a>`;
}
function renderDm(conv, force) {
  const box = $('#dm-box');
  if (!box) return;
  const sig = conv.messages.map((m) => m.id + ':' + m.is_deleted).join(',');
  if (!force && sig === lastDmSig) return;
  lastDmSig = sig;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  box.innerHTML = conv.messages.length ? conv.messages.map((m) => {
    const mine = m.sender_id === ME.id;
    return `<div class="msg ${mine ? 'me' : ''} ${m.is_deleted ? 'deleted' : ''}"><div class="meta"><span>${fmt(m.created_at)}</span>
      ${mine && m.is_read ? '<span>· Đã xem</span>' : ''}
      ${!m.is_deleted && mine ? `<button class="btn ghost" data-act="dm-delete" data-id="${m.id}" title="Thu hồi">✕</button>` : ''}
      ${!m.is_deleted && !mine ? `<button class="btn ghost" data-act="report" data-type="dm" data-id="${m.id}" title="Báo cáo">⚑</button>` : ''}</div>
      <div class="bubble">${m.is_deleted ? 'Tin nhắn đã bị thu hồi' : `${m.file_name ? dmFile(m) : ''}${m.content ? `<div>${esc(m.content)}</div>` : ''}`}</div></div>`;
  }).join('') : empty('Chưa có tin nhắn. Hãy gửi lời chào!');
  if (force || atBottom) box.scrollTop = box.scrollHeight;
}
async function loadDm(id, force) {
  if (!$('#dm-box')) return;
  try { renderDm(await api('GET', `/dm/${id}`), force); } catch (e) { clearInterval(pollTimer); }
}

// ============ Hướng dẫn ôn tập ============
async function pageGuides() {
  const p = new URLSearchParams(location.hash.split('?')[1] || '');
  const sid = p.get('subject_id') || '';
  const guides = await api('GET', '/guides' + (sid ? `?subject_id=${encodeURIComponent(sid)}` : ''));
  return `<div class="page-head"><div><h1>Hướng dẫn ôn tập</h1><p class="muted">Bài chia sẻ kinh nghiệm, lộ trình ôn tập từ các mentor khóa trên.</p></div>
      ${ME.role === 'mentor' ? '<button class="btn primary" data-act="new-guide">+ Viết hướng dẫn</button>' : ''}</div>
    <form class="card row" data-form="guide-filter"><select name="subject_id" style="max-width:320px">${subjectOptions(sid, SUBJECTS, true)}</select><button class="btn">Lọc</button></form>
    ${guides.length ? `<div class="grid" style="margin-top:1rem">${guides.map((g) => `<div class="card group-card">
      <span class="subject">${esc(g.subject_name)}</span><h3><a href="#/guides/${g.id}">${esc(g.title)}</a></h3>
      <p class="small muted">${esc(g.excerpt)}…</p>
      <div class="foot"><span class="small">${esc(g.mentor_name)} · khóa ${g.mentor_cohort}</span>${g.is_hidden ? '<span class="badge danger">Đã ẩn</span>' : ''}</div></div>`).join('')}</div>` : empty('Chưa có bài hướng dẫn nào.')}`;
}
async function pageGuide(id) {
  const g = await api('GET', `/guides/${id}`);
  window.__guide = g;
  const mine = g.mentor_id === ME.id;
  return `<div class="card"><a href="#/guides" class="small">← Tất cả hướng dẫn</a>
    <div class="row between" style="margin-top:.6rem"><span class="badge">${esc(g.subject_name)}</span>${g.is_hidden ? '<span class="badge danger">Đã bị ẩn do vi phạm</span>' : ''}</div>
    <h1 style="margin-top:.5rem">${esc(g.title)}</h1><p class="small muted">${esc(g.mentor_name)} (khóa ${g.mentor_cohort}) · ${fmt(g.created_at)}</p>
    <div class="pre" style="margin:1rem 0">${esc(g.content)}</div>
    <div class="row">${mine ? `<button class="btn sm" data-act="edit-guide" data-id="${g.id}">Sửa</button>` : ''}
      ${mine || ME.role === 'admin' ? `<button class="btn sm danger" data-act="delete-guide" data-id="${g.id}">Xóa</button>` : ''}
      ${!mine && ME.role !== 'admin' ? `<button class="btn sm ghost" data-act="report" data-type="guide" data-id="${g.id}">⚑ Báo cáo</button>` : ''}</div></div>`;
}
function guideForm(g = {}) {
  const mySubs = ME.subjects;
  if (!mySubs.length) return toast('Bạn chưa được duyệt môn nào để hướng dẫn.', 'err');
  openModal(g.id ? 'Sửa hướng dẫn' : 'Viết hướng dẫn ôn tập', `
    <div class="field"><label>Tiêu đề</label><input type="text" name="title" value="${esc(g.title || '')}" required maxlength="150"></div>
    <div class="field"><label>Môn học <span class="hint">(chỉ các môn bạn được duyệt)</span></label><select name="subject_id">${subjectOptions(g.subject_id, mySubs)}</select></div>
    <div class="field"><label>Nội dung</label><textarea name="content" rows="12" required maxlength="20000">${esc(g.content || '')}</textarea></div>`,
  async (d) => {
    if (g.id) { await api('PUT', `/guides/${g.id}`, d); toast('Đã cập nhật.', 'ok'); render(); } else { const r = await api('POST', '/guides', d); toast('Đã đăng bài.', 'ok'); location.hash = `#/guides/${r.id}`; }
  }, g.id ? 'Lưu' : 'Đăng bài');
}

// ============ Thông báo & hồ sơ ============
async function pageNotifications() {
  const list = await api('GET', '/notifications');
  return `<div class="page-head"><h1>Thông báo</h1>${list.some((n) => !n.is_read) ? '<button class="btn" data-act="read-all">Đánh dấu đã đọc tất cả</button>' : ''}</div>
    <div class="card">${list.length ? list.map((n) => `<div class="row between" style="padding:.55rem 0;border-bottom:1px solid var(--line)">
      <div>${n.is_read ? '' : '<span class="badge">Mới</span> '}${n.link && n.link.startsWith('#/') ? `<a href="${esc(n.link)}">${esc(n.content)}</a>` : esc(n.content)}</div>
      <span class="small muted">${fmt(n.created_at)}</span></div>`).join('') : empty('Không có thông báo.')}</div>`;
}

async function pageProfile() {
  const reports = ME.role !== 'admin' ? await api('GET', '/reports/mine').catch(() => []) : [];
  const pw = `<div class="card"><h2>Đổi mật khẩu</h2>${ME.must_change_password ? '<div class="notice">Bạn đang dùng mật khẩu tạm do quản trị viên cấp. Vui lòng đổi mật khẩu để tiếp tục.</div>' : ''}
    <form data-form="password"><div class="field"><label>Mật khẩu hiện tại</label><input type="password" name="old_password" required autocomplete="current-password"></div>
    <div class="row"><div class="field" style="flex:1"><label>Mật khẩu mới</label><input type="password" name="new_password" required minlength="8" autocomplete="new-password"></div>
    <div class="field" style="flex:1"><label>Nhập lại</label><input type="password" name="new_password2" required autocomplete="new-password"></div></div>
    <button class="btn primary">Đổi mật khẩu</button> <span class="small muted">Các thiết bị khác sẽ bị đăng xuất.</span></form></div>`;
  if (ME.must_change_password) return pw;
  const subIds = ME.subjects.map((s) => s.id);
  return `<div class="page-head"><h1>Hồ sơ</h1></div>
    <div class="card"><div class="row between"><h2>${esc(ME.full_name)}</h2>${roleBadge(ME.role)}</div>
      <p class="small muted">${esc(ME.email)} · MSSV ${esc(ME.student_code)} · Khóa ${ME.cohort}</p>
      <form data-form="profile"><div class="field"><label>Họ tên</label><input type="text" name="full_name" value="${esc(ME.full_name)}" required maxlength="80"></div>
        <div class="field"><label>Giới thiệu</label><textarea name="bio" maxlength="500">${esc(ME.bio)}</textarea></div>
        ${ME.role === 'mentee' ? `<div class="field"><label>Môn học quan tâm <span class="hint">(dùng để gợi ý nhóm)</span></label>${subjectChecks(subIds)}</div>`
          : ME.role === 'mentor' ? `<div class="field"><label>Môn được duyệt hướng dẫn</label><div class="row">${ME.subjects.map((s) => `<span class="badge mentor">${esc(s.name)}</span>`).join('') || '—'}</div><p class="hint">Môn hướng dẫn do quản trị viên cấp.</p></div>` : ''}
        <button class="btn primary">Lưu hồ sơ</button></form></div>
    ${ME.role === 'mentee' ? '<div class="card"><h2>Quyền mentor</h2><p class="small muted">Quyền mentor chỉ do quản trị viên cấp cho sinh viên khóa trên đã được xác minh. Liên hệ quản trị viên nếu bạn muốn hỗ trợ các nhóm.</p></div>' : ''}
    ${ME.role !== 'admin' ? `<div class="card"><h2>Lịch rảnh trong tuần</h2><p class="small muted">Dùng để nhóm chọn giờ học chung. Nhấn giữ rồi kéo để tô nhiều ô.</p>
      ${availGrid('edit', { slots: (await api('GET', '/me/availability')).slots })}
      <div class="row" style="margin-top:.7rem"><button class="btn primary" data-act="av-save">Lưu lịch rảnh</button><button class="btn" data-act="av-clear">Xóa hết</button></div></div>` : ''}
    ${pw}
    ${reports.length ? `<div class="card"><h2>Báo cáo tôi đã gửi</h2><table><tr><th>Đối tượng</th><th>Lý do</th><th>Trạng thái</th></tr>
      ${reports.map((r) => `<tr><td>${esc(r.target_type)} #${r.target_id}</td><td>${esc(r.reason)}</td><td>${statusBadge(r.status)} <span class="small muted">${esc(r.admin_note)}</span></td></tr>`).join('')}</table></div>` : ''}`;
}

// ============ Quản trị ============
async function pageAdminHome() {
  const s = await api('GET', '/admin/stats');
  const tile = (n, t, h) => `<a class="card stat" href="${h}" style="color:inherit;text-decoration:none"><div class="n">${n}</div><div class="muted">${t}</div></a>`;
  return `<div class="page-head"><h1>Tổng quan hệ thống</h1></div>
    ${s.pending_reports || s.pending_groups || s.groups_without_mentor ? `<div class="notice">Cần xử lý: <b>${s.pending_groups}</b> đề nghị lập nhóm, <b>${s.groups_without_mentor}</b> nhóm chưa có mentor, <b>${s.pending_reports}</b> báo cáo vi phạm.</div>` : ''}
    <div class="stats">${tile(s.users, 'Người dùng', '#/admin/users')}${tile(s.mentees, 'Mentee', '#/admin/users')}${tile(s.mentors, 'Mentor', '#/admin/users')}
      ${tile(s.locked, 'Tài khoản bị khóa', '#/admin/users')}${tile(s.groups, 'Nhóm hoạt động', '#/admin/groups?status=active')}${tile(s.hidden_groups, 'Nhóm bị ẩn', '#/admin/groups?status=hidden')}
      ${tile(s.documents, 'Tài liệu', '#/admin')}${tile(s.pending_reports, 'Báo cáo chờ xử lý', '#/admin/reports')}${tile(s.pending_groups, 'Nhóm chờ duyệt', '#/admin/groups?status=pending')}${tile(s.blocked_messages_24h, 'Tin nhắn bị chặn (24h)', '#/admin/moderation')}${tile(s.groups_without_mentor, 'Nhóm chưa có mentor', '#/admin/groups?status=active')}</div>`;
}
async function pageAdminUsers() {
  const p = new URLSearchParams(location.hash.split('?')[1] || '');
  window.__users = null;
  const users = await api('GET', `/admin/users?q=${encodeURIComponent(p.get('q') || '')}&role=${encodeURIComponent(p.get('role') || '')}`);
  window.__users = users;
  return `<div class="page-head"><div><h1>Người dùng & mentor</h1><p class="muted small">Tài khoản đăng ký mới luôn là Mentee. Chỉ quản trị viên cấp quyền Mentor (kèm môn được hướng dẫn).</p></div></div>
    <form class="card row" data-form="user-filter"><input type="search" name="q" value="${esc(p.get('q') || '')}" placeholder="Tên, email, MSSV" style="max-width:300px">
      <select name="role" style="max-width:180px"><option value="">Mọi vai trò</option>${['mentee', 'mentor', 'admin'].map((r) => `<option value="${r}" ${p.get('role') === r ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('')}</select><button class="btn">Lọc</button></form>
    <div class="card table-wrap" style="margin-top:1rem"><table><tr><th>Người dùng</th><th>MSSV / Khóa</th><th>Vai trò</th><th>Trạng thái / môn hướng dẫn</th><th></th></tr>
    ${users.map((u) => `<tr><td><b>${esc(u.full_name)}</b><div class="small muted">${esc(u.email)}</div></td><td>${esc(u.student_code)}<div class="small muted">${u.cohort}</div></td>
      <td>${u.id === ME.id ? roleBadge(u.role) : `<select data-act-change="role" data-id="${u.id}">${['mentee', 'mentor', 'admin'].map((r) => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('')}</select>`}</td>
      <td>${u.is_locked ? '<span class="badge danger">Bị khóa</span>' : '<span class="badge ok">Hoạt động</span>'}
        ${u.role === 'mentor' ? `<div class="small" style="margin-top:.3rem">${u.subjects.map((x) => esc(x.name)).join(', ') || '—'}</div>` : ''}</td>
      <td class="row">${u.id === ME.id ? '<span class="small muted">(bạn)</span>' : `<button class="btn sm ${u.is_locked ? '' : 'danger'}" data-act="lock" data-id="${u.id}" data-lock="${u.is_locked ? 0 : 1}">${u.is_locked ? 'Mở khóa' : 'Khóa'}</button>
        <button class="btn sm" data-act="reset-pw" data-id="${u.id}">Cấp mật khẩu tạm</button>
        ${u.role === 'mentor' ? `<button class="btn sm" data-act="mentor-subjects" data-id="${u.id}">Môn hướng dẫn</button>` : ''}`}</td></tr>`).join('')}</table></div>`;
}
async function pageAdminSubjects() {
  const subs = await api('GET', '/admin/subjects');
  window.__subs = subs;
  return `<div class="page-head"><h1>Quản lý môn học</h1><button class="btn primary" data-act="subject-form">+ Thêm môn</button></div>
    <div class="card table-wrap"><table><tr><th>Mã</th><th>Tên môn</th><th>Tín chỉ</th><th>Số nhóm</th><th>Trạng thái</th><th></th></tr>
    ${subs.map((s) => `<tr><td>${esc(s.code)}</td><td>${esc(s.name)}</td><td>${s.credits}</td><td>${s.groups_count}</td><td>${s.is_active ? '<span class="badge ok">Hoạt động</span>' : '<span class="badge gray">Ngừng</span>'}</td>
      <td class="row"><button class="btn sm" data-act="subject-form" data-id="${s.id}">Sửa</button><button class="btn sm danger" data-act="subject-delete" data-id="${s.id}">Xóa</button></td></tr>`).join('')}</table></div>`;
}
async function pageAdminGroups() {
  const p = new URLSearchParams(location.hash.split('?')[1] || '');
  const st = p.get('status') || 'pending';
  const [gs, mentors] = await Promise.all([api('GET', `/admin/groups?status=${st}`), api('GET', '/mentors')]);
  window.__adminGroups = gs; window.__allMentors = mentors;
  const tabs = [['pending', 'Chờ duyệt'], ['active', 'Đang hoạt động'], ['hidden', 'Bị ẩn'], ['rejected', 'Bị từ chối']];
  const head = `<div class="page-head"><div><h1>Duyệt & quản lý nhóm</h1><p class="muted small">Duyệt đề nghị lập nhóm (kiểm tra thông tin môn học), phân công mentor phụ trách duyệt thành viên. Quản trị viên không đọc thảo luận riêng của nhóm.</p></div>
    <div class="row">${tabs.map(([k, t]) => `<a class="btn sm ${k === st ? 'primary' : ''}" href="#/admin/groups?status=${k}">${t}</a>`).join('')}</div></div>`;
  if (!gs.length) return head + empty('Không có nhóm nào.');
  if (st === 'pending' || st === 'rejected') {
    return head + gs.map((g) => `<div class="card">
      <div class="row between"><div><b style="font-size:1.05rem">${esc(g.name)}</b> <span class="small muted">· đề nghị ${fmt(g.created_at)}</span></div>${gStatusBadge(g.status)}</div>
      <table style="margin:.6rem 0"><tr><th style="width:170px">Mã môn</th><td><b>${esc(g.subject_code)}</b> ${g.existing_subject_id ? '<span class="badge ok">Có trong hệ thống</span>' : '<span class="badge warn">Môn mới — sẽ được tạo khi duyệt</span>'}</td></tr>
        <tr><th>Tên môn / Tín chỉ</th><td>${esc(g.subject_name)} · ${g.credits} TC</td></tr>
        <tr><th>Học kỳ</th><td>${esc(g.semester)}</td></tr>
        <tr><th>Giảng viên</th><td>${esc(g.lecturer)}${g.course_class ? ` · Lớp HP ${esc(g.course_class)}` : ''}</td></tr>
        <tr><th>Người đề nghị</th><td>${esc(g.creator_name)} · MSSV ${esc(g.creator_code)} · lớp ${esc(g.creator_class || '—')}</td></tr>
        <tr><th>Sức chứa / Thời gian</th><td>${g.capacity} SV · ${esc(g.schedule_note)}</td></tr>
        <tr><th>Mục tiêu</th><td class="pre">${esc(g.description)}</td></tr>
        ${g.admin_note ? `<tr><th>Ghi chú admin</th><td>${esc(g.admin_note)}</td></tr>` : ''}</table>
      ${g.status === 'pending' ? `<div class="row"><button class="btn sm primary" data-act="group-review" data-id="${g.id}" data-action="approve">Duyệt & phân công mentor</button>
        <button class="btn sm danger" data-act="group-review" data-id="${g.id}" data-action="reject">Từ chối</button></div>` : `<button class="btn sm danger" data-act="delete-group" data-id="${g.id}">Xóa</button>`}</div>`).join('');
  }
  return head + `<div class="card table-wrap"><table><tr><th>Nhóm</th><th>Môn</th><th>Người đề nghị</th><th>SV</th><th>Mentor (★ trưởng nhóm)</th><th></th></tr>
    ${gs.map((g) => `<tr><td><a href="#/groups/${g.id}">${esc(g.name)}</a>${g.pending_reports ? ` <span class="badge danger">${g.pending_reports} báo cáo</span>` : ''}<div class="small muted">${esc(g.semester)}</div></td>
      <td>${esc(g.subject_code)}<div class="small muted">${esc(g.subject_name)}</div></td><td>${esc(g.creator_name)}</td><td>${g.students}/${g.capacity}</td>
      <td>${g.mentor_list.length ? g.mentor_list.map((m) => `<div class="row" style="gap:.2rem">${m.role === 'leader' ? '★ ' : ''}${esc(m.full_name)}<button class="btn ghost sm" data-act="remove-mentor" data-gid="${g.id}" data-id="${m.id}" title="Gỡ mentor">✕</button></div>`).join('') : '<span class="badge danger">Chưa có</span>'}</td>
      <td class="row">${g.mentor_list.length < 3 ? `<button class="btn sm" data-act="assign-mentor" data-id="${g.id}">+ Mentor</button>` : ''}
        <button class="btn sm" data-act="group-status" data-id="${g.id}" data-status="${g.status === 'active' ? 'hidden' : 'active'}">${g.status === 'active' ? 'Ẩn' : 'Hiện lại'}</button>
        <button class="btn sm danger" data-act="delete-group" data-id="${g.id}">Xóa</button></td></tr>`).join('')}</table></div>`;
}
function mentorOptions(g, exclude = []) {
  const ms = window.__allMentors.filter((m) => !exclude.includes(m.id));
  const fit = (m) => m.subjects.some((x) => x.code === g.subject_code);
  ms.sort((a, b) => fit(b) - fit(a));
  return ms.map((m) => `<option value="${m.id}">${esc(m.full_name)} (khóa ${m.cohort})${fit(m) ? ' ✓ hướng dẫn môn này' : ''}</option>`).join('');
}
async function pageAdminReports() {
  const p = new URLSearchParams(location.hash.split('?')[1] || '');
  const st = p.get('status') || 'pending';
  const rs = await api('GET', `/admin/reports?status=${st}`);
  const TYPE = { group: 'Nhóm', message: 'Tin nhắn', document: 'Tài liệu', user: 'Người dùng', guide: 'Hướng dẫn' };
  return `<div class="page-head"><h1>Xử lý báo cáo vi phạm</h1><div class="row">${['pending', 'resolved', 'dismissed'].map((s) => `<a class="btn sm ${s === st ? 'primary' : ''}" href="#/admin/reports?status=${s}">${STATUS[s][1]}</a>`).join('')}</div></div>
    ${rs.length ? rs.map((r) => `<div class="card"><div class="row between"><div><span class="badge">${TYPE[r.target_type]}</span> <b>#${r.target_id}</b>
        <span class="small muted">· báo cáo bởi ${esc(r.reporter_name)} · ${fmt(r.created_at)}</span></div>${statusBadge(r.status)}</div>
      <p style="margin-top:.5rem"><b>Lý do:</b> ${esc(r.reason)}</p>
      <div class="notice pre" style="border-color:#99a7c2;background:#f5f7fb">${esc(r.target_snapshot)}</div>
      <p class="small muted">Chủ sở hữu nội dung: ${esc(r.owner_name || '—')} ${r.owner_role ? roleBadge(r.owner_role) : ''} ${r.owner_locked ? '<span class="badge danger">đã khóa</span>' : ''}</p>
      ${r.admin_note ? `<p class="small">Ghi chú xử lý: ${esc(r.admin_note)}</p>` : ''}
      ${r.status === 'pending' ? `<div class="row"><button class="btn sm" data-act="report-handle" data-id="${r.id}" data-action="dismiss">Không vi phạm</button>
        ${r.target_type !== 'user' ? `<button class="btn sm danger" data-act="report-handle" data-id="${r.id}" data-action="remove_content">Gỡ nội dung</button>` : ''}
        ${r.owner_role !== 'admin' ? `<button class="btn sm danger" data-act="report-handle" data-id="${r.id}" data-action="lock_user">Khóa tài khoản vi phạm</button>` : ''}</div>` : ''}</div>`).join('') : empty('Không có báo cáo.')}`;
}
async function pageAdminModeration() {
  const d = await api('GET', '/admin/moderation');
  return `<div class="page-head"><div><h1>Kiểm duyệt ngôn từ</h1><p class="muted small">Mọi nội dung người dùng nhập (thảo luận, tin nhắn riêng, đăng ký, hồ sơ, đề nghị lập nhóm, kết nối mentor, hướng dẫn, báo cáo…) có ngôn từ tục tĩu đều bị chặn ngay khi gửi và không được lưu.
      Bộ lọc nhận diện cả có dấu, không dấu, viết tắt, chèn ký tự (đ.m), lặp chữ và thay số. Vi phạm 3 lần/24 giờ → tạm khóa nhắn tin 30 phút.</p></div></div>
    <div class="card"><h3>Kiểm tra thử</h3><form data-form="mod-check" class="row"><input type="text" name="text" maxlength="500" placeholder="Nhập một câu để xem bộ lọc có chặn không" style="flex:1;min-width:240px"><button class="btn">Kiểm tra</button></form>
      <div id="mod-result" class="small" style="margin-top:.5rem"></div></div>
    <div class="card"><h3>Từ cấm bổ sung</h3><p class="small muted">Danh sách mặc định có sẵn trong hệ thống. Thêm từ/cụm từ riêng của trường tại đây (khớp cả có dấu và không dấu).</p>
      <form data-form="banned-word" class="row"><input type="text" name="word" required minlength="2" maxlength="40" placeholder="VD: một từ lóng mới" style="max-width:320px"><button class="btn primary">Thêm</button></form>
      <div class="row" style="margin-top:.7rem">${d.custom_words.length ? d.custom_words.map((w) => `<span class="badge gray" style="font-size:.85rem">${esc(w.word)} <button class="btn ghost sm" data-act="banned-del" data-id="${w.id}" title="Xóa" style="padding:0 .2rem">✕</button></span>`).join('') : '<span class="small muted">Chưa có từ bổ sung.</span>'}</div></div>
    <div class="card table-wrap"><h3>Nội dung bị chặn gần đây</h3>${d.logs.length ? `<table><tr><th>Thời gian</th><th>Người gửi</th><th>Nơi phát hiện</th><th>Nội dung bị chặn</th><th>Từ vi phạm</th><th></th></tr>
      ${d.logs.map((l) => `<tr><td class="small">${fmt(l.created_at)}</td><td>${l.user_id ? `${esc(l.full_name)}<div class="small muted">${esc(l.email)} · ${l.total} lần</div>` : '<span class="muted">Khách (chưa đăng nhập)</span>'}</td><td>${esc(l.source)}${l.group_name ? `<div class="small muted">${esc(l.group_name)}</div>` : ''}</td>
        <td class="pre small">${esc(l.content)}</td><td><span class="badge danger">${esc(l.matched)}</span></td>
        <td>${!l.user_id ? '' : l.is_locked ? '<span class="badge danger">Đã khóa</span>' : `<button class="btn sm danger" data-act="lock" data-id="${l.user_id}" data-lock="1">Khóa tài khoản</button>`}</td></tr>`).join('')}</table>` : empty('Chưa có nội dung nào bị chặn.')}</div>`;
}
async function pageAdminLogs() {
  const logs = await api('GET', '/admin/audit-logs');
  return `<div class="page-head"><h1>Nhật ký quản trị</h1></div><div class="card table-wrap"><table><tr><th>Thời gian</th><th>Người thực hiện</th><th>Hành động</th><th>Chi tiết</th></tr>
    ${logs.map((l) => `<tr><td class="small">${fmt(l.created_at)}</td><td>${esc(l.actor_name || '—')}</td><td><code>${esc(l.action)}</code></td><td class="small">${esc(l.detail)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Chưa có hoạt động.</td></tr>'}</table></div>`;
}

// ============ Xử lý form (event delegation) ============
const FORMS = {
  async login(d) { const r = await api('POST', '/auth/login', d); ME = r.user; await loadSubjects(); location.hash = home(); },
  async register(d) {
    if (d.password !== d.password2) throw new Error('Mật khẩu nhập lại không khớp.');
    delete d.password2;
    const r = await api('POST', '/auth/register', { ...d, cohort: Number(d.cohort) });
    ME = r.user; await loadSubjects(); toast('Đăng ký thành công!', 'ok'); location.hash = home();
  },
  search(d) { const q = new URLSearchParams(); Object.entries(d).forEach(([k, v]) => v && q.set(k, v)); location.hash = '#/groups' + (q.toString() ? '?' + q : ''); },
  'mentor-filter'(d) { location.hash = '#/mentors' + (d.subject_id ? '?subject_id=' + d.subject_id : ''); },
  'guide-filter'(d) { location.hash = '#/guides' + (d.subject_id ? '?subject_id=' + d.subject_id : ''); },
  'user-filter'(d) { location.hash = `#/admin/users?q=${encodeURIComponent(d.q || '')}&role=${d.role || ''}`; },
  async message(d, form) {
    await api('POST', `/groups/${form.dataset.id}/messages`, d);
    form.reset(); loadChat(form.dataset.id, true);
  },
  async upload(_d, form) {
    const fd = new FormData(form);
    const f = fd.get('file');
    if (!f || !f.size) throw new Error('Chưa chọn file.');
    if (f.size > 10 * 1024 * 1024) throw new Error('File vượt quá 10MB.');
    await api('POST', `/groups/${form.dataset.id}/documents`, fd, true);
    toast('Đã tải lên tài liệu.', 'ok'); render();
  },
  async session(d, form) {
    if (!d.start_at || !d.end_at) throw new Error('Chọn thời gian bắt đầu và kết thúc.');
    await api('POST', `/groups/${form.dataset.id}/sessions`, { ...d, start_at: new Date(d.start_at).toISOString(), end_at: new Date(d.end_at).toISOString() });
    toast('Đã tạo lịch học.', 'ok'); render();
  },
  async dm(d, form) {
    const file = form.querySelector('[data-dm-file]').files[0];
    if (file) {
      if (file.size > 10 * 1024 * 1024) throw new Error('File vượt quá 10MB.');
      const fd = new FormData(); fd.append('file', file); if (d.content) fd.append('content', d.content);
      await api('POST', `/dm/${form.dataset.id}/files`, fd, true);
    } else {
      if (!d.content || !d.content.trim()) throw new Error('Nhập tin nhắn hoặc chọn file để gửi.');
      await api('POST', `/dm/${form.dataset.id}`, { content: d.content });
    }
    form.reset(); showDmChip(null); loadDm(form.dataset.id, true);
  },
  async 'topic-add'(d, form) { await api('POST', `/subjects/${form.dataset.sid}/topics`, d); toast('Đã thêm chủ đề.', 'ok'); render(); },
  async 'mod-check'(d) {
    const r = await api('POST', '/admin/moderation/check', d);
    $('#mod-result').innerHTML = r.matched.length ? `<span class="badge danger">Bị chặn</span> Từ vi phạm: ${r.matched.map(esc).join(', ')}` : '<span class="badge ok">Hợp lệ</span> Câu này được phép gửi.';
  },
  async 'banned-word'(d) { await api('POST', '/admin/banned-words', d); toast('Đã thêm từ cấm.', 'ok'); render(); },
  async profile(d) { const r = await api('PUT', '/me', d); ME = r.user; toast('Đã lưu hồ sơ.', 'ok'); render(); },
  async password(d) {
    if (d.new_password !== d.new_password2) throw new Error('Mật khẩu nhập lại không khớp.');
    await api('POST', '/auth/change-password', d); toast('Đã đổi mật khẩu.', 'ok'); await refreshMe(); location.hash = home(); render();
  },
};
document.addEventListener('submit', async (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const btn = form.querySelector('button:not([type=button])');
  if (btn) btn.disabled = true;
  try { await FORMS[form.dataset.form](formToObj(form), form); } catch (err) { toast(err.message, 'err'); } finally { if (btn) btn.disabled = false; }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && e.target.matches('.chat-form textarea')) { e.preventDefault(); e.target.form.requestSubmit(); }
  if (e.key === 'Escape') closeModal();
});

// ============ Xử lý nút bấm ============
const confirmDo = async (msg, fn) => { if (confirm(msg)) { try { await fn(); } catch (e) { toast(e.message, 'err'); } } };
const ACT = {
  'close-modal': closeModal,
  'toggle-menu': () => $('#side').classList.toggle('open'),
  demo(el) { const f = $('form[data-form=login]'); f.email.value = el.dataset.email; f.password.value = el.dataset.pw; },
  async logout() { await api('POST', '/auth/logout').catch(() => {}); ME = null; location.hash = '#/login'; },
  'create-group'() {
    openModal('Đề nghị lập nhóm học tập', fullGroupForm(), async (d) => {
      const r = await api('POST', '/groups', d);
      toast('Đã gửi đề nghị. Vui lòng chờ quản trị viên duyệt.', 'ok'); location.hash = `#/groups/${r.id}`;
    }, 'Gửi duyệt');
  },
  'edit-group'() {
    const g = window.__group;
    openModal('Sửa thông tin nhóm', activeGroupForm(g), async (d) => { await api('PUT', `/groups/${g.id}`, { ...d, capacity: Number(d.capacity) }); toast('Đã lưu.', 'ok'); render(); });
  },
  'delete-group'(el) {
    confirmDo('Giải tán/xóa nhóm sẽ xóa toàn bộ thảo luận, tài liệu và lịch học của nhóm. Không thể hoàn tác. Tiếp tục?', async () => {
      await api('DELETE', `/groups/${el.dataset.id}`); toast('Đã xóa nhóm.', 'ok');
      if (location.hash.startsWith('#/admin')) render(); else location.hash = ME.role === 'admin' ? '#/admin/groups' : '#/my-groups';
    });
  },
  join(el) {
    const id = el.dataset.id;
    openModal(`Xin tham gia "${el.dataset.name}"`, `<p class="small muted">Yêu cầu sẽ được gửi tới <b>mentor của nhóm</b> để duyệt.</p>
      <div class="field"><label>Lớp đang học * <span class="hint">(VD: 25CTT2)</span></label><input type="text" name="class_name" required maxlength="20" pattern="[A-Za-z0-9][A-Za-z0-9_.\\-]*"></div>
      <div class="field"><label>Lời nhắn cho mentor <span class="hint">(không bắt buộc)</span></label><textarea name="message" maxlength="300" placeholder="VD: Em đang học lớp thầy Minh, muốn ôn thêm phần con trỏ."></textarea></div>`,
    async (d) => {
      if (!d.class_name || !d.class_name.trim()) throw new Error('Vui lòng nhập lớp đang học.');
      await api('POST', `/groups/${id}/join`, d); toast('Đã gửi yêu cầu, chờ mentor của nhóm duyệt.', 'ok'); render();
    }, 'Gửi yêu cầu');
  },
  'cancel-join'(el) { confirmDo('Hủy yêu cầu tham gia?', async () => { await api('DELETE', `/groups/${el.dataset.id}/requests/mine`); render(); }); },
  leave(el) { confirmDo('Bạn chắc chắn muốn rời nhóm?', async () => { await api('POST', `/groups/${el.dataset.id}/leave`); toast('Đã rời nhóm.', 'ok'); location.hash = '#/my-groups'; }); },
  kick(el) { confirmDo('Mời thành viên này rời nhóm?', async () => { await api('DELETE', `/groups/${el.dataset.gid}/members/${el.dataset.id}`); render(); }); },
  transfer(el) { confirmDo('Chuyển quyền trưởng nhóm cho mentor này? Bạn sẽ trở thành mentor phụ của nhóm.', async () => { await api('POST', `/groups/${el.dataset.gid}/transfer`, { user_id: Number(el.dataset.id) }); toast('Đã chuyển quyền.', 'ok'); render(); }); },
  async req(el) {
    if (el.dataset.action === 'reject') {
      openModal('Từ chối yêu cầu', '<div class="field"><label>Lý do <span class="hint">(gửi cho người xin)</span></label><textarea name="note" maxlength="300"></textarea></div>',
        async (d) => { await api('POST', `/groups/${el.dataset.gid}/requests/${el.dataset.id}`, { action: 'reject', note: d.note }); toast('Đã từ chối.', 'ok'); render(); }, 'Từ chối', true);
      return;
    }
    try { await api('POST', `/groups/${el.dataset.gid}/requests/${el.dataset.id}`, { action: 'approve' }); toast('Đã duyệt thành viên.', 'ok'); } catch (e) { toast(e.message, 'err'); }
    render();
  },
  'delete-msg'(el) { confirmDo('Xóa tin nhắn này?', async () => { await api('DELETE', `/messages/${el.dataset.id}`); loadChat(window.__group.id, true); }); },
  'delete-doc'(el) { confirmDo('Xóa tài liệu này?', async () => { await api('DELETE', `/documents/${el.dataset.id}`); render(); }); },
  'delete-session'(el) { confirmDo('Xóa buổi học này?', async () => { await api('DELETE', `/sessions/${el.dataset.id}`); render(); }); },
  report(el) {
    openModal('Báo cáo vi phạm', `<p class="small muted">Báo cáo sẽ được gửi đến quản trị viên. Lạm dụng báo cáo có thể bị xử lý.</p>
      <div class="field"><label>Lý do</label><textarea name="reason" required minlength="10" maxlength="1000" placeholder="Mô tả vi phạm (ít nhất 10 ký tự)"></textarea></div>`,
    async (d) => { await api('POST', '/reports', { ...d, target_type: el.dataset.type, target_id: Number(el.dataset.id) }); toast('Đã gửi báo cáo.', 'ok'); }, 'Gửi báo cáo', true);
  },
  async 'mentor-request'(el) {
    const m = window.__mentors.find((x) => x.id === Number(el.dataset.id));
    const mine = (await api('GET', '/groups?mine=1')).filter((g) => g.status === 'active');
    openModal(`Kết nối với ${m.full_name}`, `
      <div class="field"><label>Môn cần hỗ trợ</label><select name="subject_id">${subjectOptions('', m.subjects)}</select></div>
      <div class="field"><label>Mời vào nhóm <span class="hint">(không bắt buộc — mentor chấp nhận sẽ vào nhóm)</span></label><select name="group_id"><option value="">— Không —</option>
        ${mine.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Lời nhắn</label><textarea name="message" required minlength="10" maxlength="1000" placeholder="Giới thiệu bản thân và điều bạn cần hỗ trợ…"></textarea></div>`,
    async (d) => { await api('POST', '/mentor-requests', { ...d, mentor_id: m.id, group_id: d.group_id ? Number(d.group_id) : null }); toast('Đã gửi yêu cầu kết nối.', 'ok'); }, 'Gửi');
  },
  'mreq-respond'(el) {
    const accept = el.dataset.action === 'accept';
    openModal(accept ? 'Chấp nhận kết nối' : 'Từ chối kết nối', `<div class="field"><label>Lời phản hồi <span class="hint">(không bắt buộc)</span></label><textarea name="reply" maxlength="1000"></textarea></div>`,
      async (d) => { const r = await api('POST', `/mentor-requests/${el.dataset.id}/respond`, { ...d, action: el.dataset.action }); toast(r.joined_group ? 'Đã chấp nhận và tham gia nhóm.' : 'Đã phản hồi.', 'ok'); render(); },
      accept ? 'Chấp nhận' : 'Từ chối', !accept);
  },
  'mreq-cancel'(el) { confirmDo('Hủy lời mời này?', async () => { await api('POST', `/mentor-requests/${el.dataset.id}/cancel`); render(); }); },
  'mreq-end'(el) { confirmDo('Kết thúc kết nối? Hai bạn sẽ không nhắn tin riêng được nữa (trừ khi đang cùng nhóm).', async () => { await api('POST', `/mentor-requests/${el.dataset.id}/end`); toast('Đã kết thúc kết nối.', 'ok'); render(); }); },
  'mentor-invite'(el) {
    const x = window.__mentees.find((m) => m.id === Number(el.dataset.id));
    openModal(`Mời ${x.full_name} kết nối`, `<p class="small muted">Mentee nhận được lời mời và có thể chấp nhận hoặc từ chối. Sau khi kết nối, hai bạn nhắn tin riêng được.</p>
      <div class="field"><label>Môn hỗ trợ</label><select name="subject_id">${subjectOptions(x.subject_id, window.__mySubjects)}</select></div>
      <div class="field"><label>Lời nhắn</label><textarea name="message" required minlength="10" maxlength="1000">Chào ${esc(x.full_name)}, anh/chị là mentor nhóm ${esc(x.group_name)}. Em cần hỗ trợ thêm môn này thì kết nối với anh/chị nhé.</textarea></div>`,
    async (d) => { await api('POST', '/mentor-invites', { ...d, mentee_id: x.id, subject_id: Number(d.subject_id) }); toast('Đã gửi lời mời kết nối.', 'ok'); render(); }, 'Gửi lời mời');
  },
  async 'dm-block'(el) {
    if (el.dataset.blocked === '1') { await api('DELETE', `/dm/${el.dataset.id}/block`); toast('Đã bỏ chặn.', 'ok'); return render(); }
    confirmDo('Chặn người này? Họ sẽ không nhắn tin riêng cho bạn được nữa.', async () => { await api('POST', `/dm/${el.dataset.id}/block`); toast('Đã chặn.', 'ok'); render(); });
  },
  'dm-file-clear'() { const inp = $('[data-dm-file]'); if (inp) inp.value = ''; showDmChip(null); },
  'dm-delete'(el) { confirmDo('Thu hồi tin nhắn này?', async () => { await api('DELETE', `/dm/messages/${el.dataset.id}`); loadDm(window.__dmWith, true); }); },
  'new-guide'() { guideForm(); },
  'edit-guide'() { guideForm(window.__guide); },
  'delete-guide'(el) { confirmDo('Xóa bài hướng dẫn?', async () => { await api('DELETE', `/guides/${el.dataset.id}`); location.hash = '#/guides'; }); },
  async 'read-all'() { await api('POST', '/notifications/read-all'); await refreshMe(); render(); },
  lock(el) {
    const lock = el.dataset.lock === '1';
    if (!lock) return confirmDo('Mở khóa tài khoản này?', async () => { await api('PATCH', `/admin/users/${el.dataset.id}`, { is_locked: 0 }); render(); });
    openModal('Khóa tài khoản', '<p class="small">Người dùng sẽ bị đăng xuất ngay và không thể đăng nhập.</p><div class="field"><label>Lý do</label><textarea name="reason" required maxlength="200"></textarea></div>',
      async (d) => { await api('PATCH', `/admin/users/${el.dataset.id}`, { is_locked: 1, reason: d.reason }); toast('Đã khóa.', 'ok'); render(); }, 'Khóa', true);
  },
  'reset-pw'(el) {
    confirmDo('Cấp mật khẩu tạm? Người dùng sẽ bị đăng xuất và phải đổi mật khẩu khi đăng nhập lại.', async () => {
      const r = await api('POST', `/admin/users/${el.dataset.id}/reset-password`);
      openModal('Mật khẩu tạm', `<p>Gửi mật khẩu này cho người dùng qua kênh an toàn. Nó chỉ hiển thị <b>một lần</b>.</p><p style="font-size:1.3rem"><code>${esc(r.temp_password)}</code></p>`, async () => {}, 'Đã ghi lại');
    });
  },
  'group-review'(el) {
    const g = window.__adminGroups.find((x) => x.id === Number(el.dataset.id));
    if (el.dataset.action === 'reject') {
      openModal(`Từ chối nhóm "${g.name}"`, '<div class="field"><label>Lý do * <span class="hint">(trưởng nhóm sẽ thấy để sửa lại)</span></label><textarea name="note" required minlength="5" maxlength="500"></textarea></div>',
        async (d) => { await api('POST', `/admin/groups/${g.id}/review`, { action: 'reject', note: d.note }); toast('Đã từ chối.', 'ok'); render(); }, 'Từ chối', true);
      return;
    }
    if (!window.__allMentors.length) return toast('Chưa có mentor nào. Hãy cấp quyền mentor cho một tài khoản trước.', 'err');
    openModal(`Duyệt nhóm "${g.name}"`, `${g.existing_subject_id ? '' : `<div class="notice">Môn <b>${esc(g.subject_code)} — ${esc(g.subject_name)}</b> (${g.credits} TC) chưa có trong hệ thống và sẽ được tạo khi duyệt.</div>`}
      <div class="field"><label>Mentor phụ trách — trưởng nhóm * <span class="hint">(quản lý nhóm, sửa thông tin, duyệt thành viên)</span></label><select name="mentor_id" required>${mentorOptions(g)}</select></div>
      <div class="field"><label>Ghi chú</label><textarea name="note" maxlength="500"></textarea></div>`,
    async (d) => { await api('POST', `/admin/groups/${g.id}/review`, { action: 'approve', mentor_id: Number(d.mentor_id), note: d.note }); toast('Đã duyệt nhóm.', 'ok'); render(); }, 'Duyệt');
  },
  'assign-mentor'(el) {
    const g = window.__adminGroups.find((x) => x.id === Number(el.dataset.id));
    openModal(`Thêm mentor cho "${g.name}"`, `<div class="field"><label>Mentor</label><select name="mentor_id">${mentorOptions(g, g.mentor_list.map((m) => m.id))}</select></div>`,
      async (d) => { await api('POST', `/admin/groups/${g.id}/mentors`, { mentor_id: Number(d.mentor_id) }); toast('Đã phân công.', 'ok'); render(); }, 'Phân công');
  },
  'remove-mentor'(el) {
    confirmDo('Gỡ mentor khỏi nhóm? Nếu nhóm không còn mentor thì sẽ không duyệt được thành viên mới.', async () => {
      const r = await api('DELETE', `/admin/groups/${el.dataset.gid}/mentors/${el.dataset.id}`);
      if (!r.remaining) toast('Nhóm hiện không còn mentor — hãy phân công mentor mới.', 'err');
      render();
    });
  },
  'mentor-subjects'(el) {
    const u = window.__users.find((x) => x.id === Number(el.dataset.id));
    openModal(`Môn hướng dẫn của ${u.full_name}`, `<div class="field">${subjectChecks(u.subjects.map((x) => x.id))}</div>`,
      async (d) => { await api('PUT', `/admin/users/${u.id}/subjects`, { subject_ids: (d.subject_ids || []).map(Number) }); toast('Đã cập nhật.', 'ok'); render(); });
  },
  'subject-form'(el) {
    const s = el.dataset.id ? window.__subs.find((x) => x.id === Number(el.dataset.id)) : {};
    openModal(s.id ? 'Sửa môn học' : 'Thêm môn học', `<div class="row"><div class="field" style="flex:1"><label>Mã môn</label><input type="text" name="code" value="${esc(s.code || '')}" required maxlength="20"></div>
      <div class="field" style="width:120px"><label>Tín chỉ</label><input type="number" name="credits" min="1" max="10" value="${s.credits || 4}" required></div></div>
      <div class="field"><label>Tên môn</label><input type="text" name="name" value="${esc(s.name || '')}" required maxlength="120"></div>
      ${s.id ? `<label class="row" style="font-weight:400"><input type="checkbox" name="is_active" value="1" ${s.is_active ? 'checked' : ''}> Đang hoạt động (bỏ chọn để ngừng dùng cho nhóm mới)</label>` : ''}`,
    async (d) => {
      const body = { code: d.code, name: d.name, credits: Number(d.credits), is_active: d.is_active ? 1 : 0 };
      if (s.id) await api('PUT', `/admin/subjects/${s.id}`, body); else await api('POST', '/admin/subjects', body);
      await loadSubjects(); toast('Đã lưu.', 'ok'); render();
    });
  },
  async 'av-save'(el) {
    const grid = el.closest('.card').querySelector('.av-grid[data-av=edit]');
    const slots = [...grid.querySelectorAll('.av-cell.on')].map((c) => c.dataset.slot);
    el.disabled = true;
    try { await api('PUT', '/me/availability', { slots }); toast(`Đã lưu ${slots.length} ô rảnh.`, 'ok'); if (location.hash.includes('/avail')) render(); } catch (e) { toast(e.message, 'err'); } finally { el.disabled = false; }
  },
  'av-clear'(el) { el.closest('.card').querySelectorAll('.av-grid[data-av=edit] .av-cell.on').forEach((c) => c.classList.remove('on')); toast('Đã bỏ chọn tất cả — bấm Lưu để cập nhật.'); },
  'av-cell'(el) {
    const [d, h] = el.dataset.slot.split('-').map(Number);
    const ms = window.__av.members.filter((m) => m.has_set);
    const free = ms.filter((m) => m.slots.includes(el.dataset.slot));
    const busy = ms.filter((m) => !m.slots.includes(el.dataset.slot));
    const name = (m) => `${esc(m.full_name)}${m.role === 'leader' || m.role === 'mentor' ? ' <span class="badge mentor">Mentor</span>' : ''}`;
    document.querySelectorAll('.av-cell.picked').forEach((c) => c.classList.remove('picked'));
    el.classList.add('picked');
    $('#av-detail').innerHTML = `<b>${DAY_NAME[d]}, ${h}:00–${h + 1}:00</b> · <span style="color:var(--ok)">Rảnh (${free.length}):</span> ${free.map(name).join(', ') || '—'}
      · <span style="color:var(--danger)">Bận (${busy.length}):</span> ${busy.map(name).join(', ') || '—'}`;
  },
  'topic-del'(el) { confirmDo('Xóa chủ đề này khỏi môn học?', async () => { await api('DELETE', `/topics/${el.dataset.id}`); render(); }); },
  'banned-del'(el) { confirmDo('Xóa từ này khỏi danh sách cấm?', async () => { await api('DELETE', `/admin/banned-words/${el.dataset.id}`); render(); }); },
  'subject-delete'(el) { confirmDo('Xóa môn học?', async () => { await api('DELETE', `/admin/subjects/${el.dataset.id}`); await loadSubjects(); render(); }); },
  async 'group-status'(el) { try { await api('PATCH', `/admin/groups/${el.dataset.id}`, { status: el.dataset.status }); } catch (e) { toast(e.message, 'err'); } render(); },
  'report-handle'(el) {
    const labels = { dismiss: 'Đánh dấu không vi phạm', remove_content: 'Gỡ nội dung vi phạm', lock_user: 'Khóa tài khoản vi phạm' };
    openModal(labels[el.dataset.action], '<div class="field"><label>Ghi chú xử lý <span class="hint">(người báo cáo sẽ thấy)</span></label><textarea name="note" maxlength="500"></textarea></div>',
      async (d) => { await api('POST', `/admin/reports/${el.dataset.id}`, { action: el.dataset.action, note: d.note }); toast('Đã xử lý báo cáo.', 'ok'); render(); }, 'Xác nhận', el.dataset.action !== 'dismiss');
  },
};
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el && ACT[el.dataset.act]) { e.preventDefault(); ACT[el.dataset.act](el); }
  if (e.target.classList.contains('modal-bg')) closeModal();
  if (e.target.closest('.nav a')) $('#side')?.classList.remove('open');
});
document.addEventListener('change', async (e) => {
  const el = e.target.closest('[data-act-change=role]');
  if (!el) return;
  const id = Number(el.dataset.id);
  if (el.value === 'mentor') {
    // Cấp quyền mentor: bắt buộc chọn môn được hướng dẫn
    openModal('Cấp quyền Mentor', `<p class="small">Người dùng sẽ phải đăng nhập lại. Nếu đang là thành viên của nhóm nào, họ sẽ trở thành mentor của nhóm đó.</p>
      <div class="field"><label>Môn được hướng dẫn *</label>${subjectChecks([])}</div>`,
    async (d) => {
      if (!d.subject_ids?.length) throw new Error('Chọn ít nhất 1 môn.');
      await api('PATCH', `/admin/users/${id}`, { role: 'mentor', subject_ids: d.subject_ids.map(Number) }); toast('Đã cấp quyền mentor.', 'ok'); render();
    }, 'Cấp quyền');
    $('#modal-root [data-act=close-modal]').addEventListener('click', () => render(), { once: true });
    return;
  }
  if (!confirm(`Đổi vai trò người dùng thành ${ROLE_LABEL[el.value]}? Người dùng sẽ phải đăng nhập lại.`)) return render();
  try { await api('PATCH', `/admin/users/${id}`, { role: el.value }); toast('Đã đổi vai trò.', 'ok'); } catch (err) { toast(err.message, 'err'); }
  render();
});
// Tự điền tên môn & số tín chỉ khi nhập mã môn đã có trong hệ thống
document.addEventListener('input', (e) => {
  if (!e.target.matches('[data-subject-code]')) return;
  const sub = SUBJECTS.find((x) => x.code.toUpperCase() === e.target.value.trim().toUpperCase());
  if (!sub) return;
  const f = e.target.form;
  f.subject_name.value = sub.name; f.credits.value = sub.credits;
});

// Chọn file trong tin nhắn riêng: hiện khung xem trước tên + dung lượng, có nút bỏ chọn
function showDmChip(file) {
  const chip = $('#dm-file-chip');
  if (!chip) return;
  chip.hidden = !file;
  chip.innerHTML = file ? `📎 <b>${esc(file.name)}</b> <span class="muted">${size(file.size)}</span>
    ${file.size > 10 * 1024 * 1024 ? '<span style="color:var(--danger)"> · quá 10MB</span>' : ''} <button class="btn ghost sm" data-act="dm-file-clear" title="Bỏ chọn">✕</button>` : '';
}
document.addEventListener('change', (e) => { if (e.target.matches('[data-dm-file]')) showDmChip(e.target.files[0]); });

// ============ Khởi động ============
async function loadSubjects() { SUBJECTS = ME ? await api('GET', '/subjects').catch(() => []) : []; }
window.addEventListener('hashchange', render);
(async () => {
  try { await refreshMe(); } catch { ME = null; }
  await loadSubjects();
  if (!location.hash) location.hash = ME ? home() : '#/login';
  else render();
})();
