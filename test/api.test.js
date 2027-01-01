// Kiểm thử tích hợp API — chạy: npm test
// Bao gồm các tình huống kiểm thử trong bài giảng (giá trị biên sức chứa, nhóm đầy, tranh chấp chỗ cuối...)
// và các kiểm thử bảo mật/phân quyền.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-test-'));
process.env.DATA_DIR = tmp;
const { createApp } = require('../server');

let server, base, app;
test.before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

class Client {
  constructor() { this.cookie = ''; }
  async req(method, url, body, { csrf = true, form } = {}) {
    const headers = {};
    if (csrf) headers['X-Requested-With'] = 'StudyConnect';
    if (this.cookie) headers.Cookie = this.cookie;
    let payload;
    if (form) payload = form;
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + url, { method, headers, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    let data = null; try { data = await res.json(); } catch { /* file */ }
    return { status: res.status, data };
  }
  get(u) { return this.req('GET', u); }
  post(u, b) { return this.req('POST', u, b ?? {}); }
  put(u, b) { return this.req('PUT', u, b); }
  patch(u, b) { return this.req('PATCH', u, b); }
  del(u) { return this.req('DELETE', u); }
  async login(email, password) { const r = await this.post('/auth/login', { email, password }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.user; }
}
const as = async (email, pw) => { const c = new Client(); c.user = await c.login(email, pw); return c; };
let n = 0;
async function newMentee() {
  n++;
  const c = new Client();
  const r = await c.post('/auth/register', { email: `sv${n}@test.vn`, password: 'Abcd1234', full_name: `SV Test ${n}`, student_code: `T${1000 + n}`, cohort: new Date().getFullYear() });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  c.user = r.data.user;
  return c;
}


const Y = new Date().getFullYear();
let gseq = 0;
// Dữ liệu tạo nhóm đầy đủ thông tin môn học (môn CSC10012 có sẵn: Kỹ thuật lập trình, 4 TC)
const groupBody = (o = {}) => ({
  name: `Nhóm test ${++gseq}`, subject_code: 'CSC10012', subject_name: 'Kỹ thuật lập trình', credits: 4,
  semester_term: 'HK1', academic_year: `${Y}-${Y + 1}`, lecturer: 'ThS. Nguyễn Văn Minh', course_class: '',
  description: 'Ôn tập chương con trỏ và cấp phát động trước kỳ thi.', capacity: 12, schedule_note: 'Tối T3', class_name: `${Y % 100}CTT1`,
  ...o,
});
let ADMIN, MENTOR;
async function admin() { return ADMIN || (ADMIN = await as('admin@studyconnect.local', 'Admin@123')); }
async function mentor() { return MENTOR || (MENTOR = await as('mentor@studyconnect.local', 'Mentor@123')); }
/** Tạo nhóm và để admin duyệt, phân công mentor@ */
async function activeGroup(leader, o = {}) {
  // mỗi trưởng nhóm chỉ có 1 nhóm/môn => đổi mã môn nếu cần qua o
  const r = await leader.post('/groups', groupBody(o));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const a = await admin(); const m = await mentor();
  const rv = await a.post(`/admin/groups/${r.data.id}/review`, { action: 'approve', mentor_id: m.user.id });
  assert.equal(rv.status, 200, JSON.stringify(rv.data));
  return r.data.id;
}
/** Mentee xin vào nhóm và mentor duyệt */
async function joinApproved(c, id, cls = `${Y % 100}CTT2`) {
  const j = await c.post(`/groups/${id}/join`, { class_name: cls });
  assert.equal(j.status, 200, JSON.stringify(j.data));
  const m = await mentor();
  const reqs = (await m.get(`/groups/${id}/requests`)).data;
  const mine = reqs.find((x) => x.user_id === c.user.id);
  return m.post(`/groups/${id}/requests/${mine.id}`, { action: 'approve' });
}

// ---------------- Xác thực ----------------
test('Đăng ký: không thể tự gán role admin/mentor', async () => {
  const c = new Client();
  const r = await c.post('/auth/register', { email: 'hack@test.vn', password: 'Abcd1234', full_name: 'Hacker', student_code: 'H001', cohort: 2025, role: 'admin' });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.role, 'mentee');
  assert.equal((await c.get('/admin/stats')).status, 403);
});

test('Đăng ký: mật khẩu yếu, email trùng bị từ chối', async () => {
  const c = new Client();
  assert.equal((await c.post('/auth/register', { email: 'a@test.vn', password: '123', full_name: 'A B', student_code: 'X1', cohort: 2025 })).status, 400);
  assert.equal((await c.post('/auth/register', { email: 'mentee@studyconnect.local', password: 'Abcd1234', full_name: 'A B', student_code: 'X1234', cohort: 2025 })).status, 409);
});

test('Đăng nhập sai báo lỗi chung chung; sai 5 lần thì bị chặn tạm thời', async () => {
  const c = new Client();
  const r = await c.post('/auth/login', { email: 'mentee2@studyconnect.local', password: 'sai' });
  assert.equal(r.status, 401);
  assert.match(r.data.error, /Email hoặc mật khẩu/);
  for (let i = 0; i < 4; i++) await c.post('/auth/login', { email: 'mentee2@studyconnect.local', password: 'sai' });
  assert.equal((await c.post('/auth/login', { email: 'mentee2@studyconnect.local', password: 'Mentee@123' })).status, 429);
});

test('Đăng xuất hủy phiên ở server', async () => {
  const c = await as('mentee3@studyconnect.local', 'Mentee@123');
  const old = c.cookie;
  await c.post('/auth/logout');
  const c2 = new Client(); c2.cookie = old; // dùng lại cookie cũ
  assert.equal((await c2.get('/groups')).status, 401);
});

test('CSRF: request thay đổi dữ liệu thiếu header bị chặn', async () => {
  const c = await newMentee();
  const r = await c.req('POST', '/groups', groupBody(), { csrf: false });
  assert.equal(r.status, 403);
});

// ---------------- Tạo nhóm: admin duyệt, đủ thông tin môn ----------------
test('Tạo nhóm: thiếu thông tin môn/lớp bị từ chối; mã môn có sẵn phải khớp tên & tín chỉ', async () => {
  const c = await newMentee();
  for (const k of ['subject_code', 'subject_name', 'credits', 'lecturer', 'semester_term', 'academic_year', 'class_name', 'description'])
    assert.equal((await c.post('/groups', groupBody({ [k]: '' }))).status, 400, k);
  const wrong = await c.post('/groups', groupBody({ subject_name: 'Lập trình hướng đối tượng' }));
  assert.equal(wrong.status, 400);
  assert.match(wrong.data.error, /Kỹ thuật lập trình/);
  assert.equal((await c.post('/groups', groupBody({ credits: 3 }))).status, 400);
});

test('Nhóm mới chờ duyệt: người khác không thấy; admin duyệt thì mentor phụ trách thành TRƯỞNG NHÓM', async () => {
  const creator = await newMentee(); const other = await newMentee();
  const { data } = await creator.post('/groups', groupBody());
  assert.equal(data.status, 'pending');
  assert.equal((await other.get(`/groups/${data.id}`)).status, 404);
  assert.ok(!(await other.get('/groups')).data.some((g) => g.id === data.id));
  assert.ok((await creator.get('/groups?mine=1')).data.some((g) => g.id === data.id && g.status === 'pending'));
  assert.equal((await other.post(`/groups/${data.id}/join`, { class_name: '25CTT1' })).status, 404);
  assert.equal((await creator.get(`/groups/${data.id}/messages`)).status, 403); // chưa duyệt chưa dùng được
  const m = await mentor();
  assert.equal((await m.post(`/admin/groups/${data.id}/review`, { action: 'approve', mentor_id: m.user.id })).status, 403);
  const a = await admin();
  assert.equal((await a.post(`/admin/groups/${data.id}/review`, { action: 'approve' })).status, 400); // thiếu mentor phụ trách
  assert.equal((await a.post(`/admin/groups/${data.id}/review`, { action: 'approve', mentor_id: m.user.id })).status, 200);
  const g = (await creator.get(`/groups/${data.id}`)).data;
  assert.equal(g.status, 'active');
  assert.equal(g.leader.id, m.user.id);          // quyền trưởng nhóm thuộc về mentor
  assert.equal(g.my_role, 'member');             // người đề nghị là thành viên thường
  assert.equal((await m.get(`/groups/${data.id}`)).data.my_role, 'leader');
  assert.equal(g.students, 1);                   // mentor không chiếm chỗ sinh viên
});

test('Admin từ chối kèm lý do; mentee không sửa được, chỉ hủy đề nghị', async () => {
  const creator = await newMentee();
  const { data: { id } } = await creator.post('/groups', groupBody());
  assert.equal((await creator.put(`/groups/${id}`, groupBody({ name: 'Sửa khi chờ duyệt' }))).status, 403);
  const a = await admin();
  assert.equal((await a.post(`/admin/groups/${id}/review`, { action: 'reject' })).status, 400); // thiếu lý do
  assert.equal((await a.post(`/admin/groups/${id}/review`, { action: 'reject', note: 'Thiếu lịch học cụ thể' })).status, 200);
  const g = (await creator.get(`/groups/${id}`)).data;
  assert.equal(g.status, 'rejected'); assert.match(g.admin_note, /lịch học/);
  assert.equal((await creator.put(`/groups/${id}`, groupBody())).status, 403);
  assert.equal((await creator.del(`/groups/${id}`)).status, 200); // hủy đề nghị
});

test('Đề xuất môn mới: admin duyệt thì môn được tạo trong hệ thống', async () => {
  const leader = await newMentee();
  const { data: { id } } = await leader.post('/groups', groupBody({ subject_code: 'CSC99901', subject_name: 'Môn thử nghiệm', credits: 2 }));
  const a = await admin(); const m = await mentor();
  await a.post(`/admin/groups/${id}/review`, { action: 'approve', mentor_id: m.user.id });
  const subs = (await leader.get('/subjects')).data;
  assert.ok(subs.some((x) => x.code === 'CSC99901'));
});

test('Mentor/admin không tạo nhóm được (chỉ mentee đề nghị)', async () => {
  assert.equal((await (await mentor()).post('/groups', groupBody())).status, 403);
  assert.equal((await (await admin()).post('/groups', groupBody())).status, 403);
});

// ---------------- Sức chứa & tham gia (theo slide kiểm thử) ----------------
test('Giá trị biên sức chứa: 1 và 13 bị từ chối, 2 và 12 hợp lệ', async () => {
  const mk = async (capacity, code) => (await newMentee()).post('/groups', groupBody({ capacity }));
  assert.equal((await mk(1)).status, 400);
  assert.equal((await mk(2)).status, 201);
  assert.equal((await mk(12)).status, 201);
  assert.equal((await mk(13)).status, 400);
});

test('Xin tham gia bắt buộc nhập lớp đang học hợp lệ', async () => {
  const id = await activeGroup(await newMentee());
  const c = await newMentee();
  assert.equal((await c.post(`/groups/${id}/join`, {})).status, 400);
  assert.equal((await c.post(`/groups/${id}/join`, { class_name: '<b>x</b>' })).status, 400);
  assert.equal((await c.post(`/groups/${id}/join`, { class_name: '25ctt2' })).data.status, 'pending');
  const reqs = (await (await mentor()).get(`/groups/${id}/requests`)).data;
  assert.equal(reqs.find((r) => r.user_id === c.user.id).class_name, '25CTT2');
});

test('Chỉ mentor của nhóm duyệt được: người đề nghị, thành viên, mentor nhóm khác, admin đều bị chặn', async () => {
  const creator = await newMentee();
  const id = await activeGroup(creator);
  const a = await newMentee(); const b = await newMentee();
  await joinApproved(a, id);
  await b.post(`/groups/${id}/join`, { class_name: '25CTT3' });
  assert.equal((await creator.get(`/groups/${id}/requests`)).status, 403); // mentee không xem được
  const reqs = (await (await mentor()).get(`/groups/${id}/requests`)).data;
  const rid = reqs.find((x) => x.user_id === b.user.id).id;
  const other = await as('mentor2@studyconnect.local', 'Mentor@123');
  for (const c of [creator, a, await admin(), other])
    assert.equal((await c.post(`/groups/${id}/requests/${rid}`, { action: 'approve' })).status, 403);
  assert.equal((await (await mentor()).post(`/groups/${id}/requests/${rid}`, { action: 'approve' })).status, 200);
  const g = (await b.get(`/groups/${id}`)).data;
  assert.equal(g.my_role, 'member');
  assert.equal(g.members.find((m) => m.id === b.user.id).class_name, '25CTT3');
});

test('Không xin vào cùng nhóm hai lần; nhóm đầy báo từ chối; rời nhóm cập nhật chỗ trống', async () => {
  const leader = await newMentee();
  const id = await activeGroup(leader, { capacity: 2 });
  const a = await newMentee(); const b = await newMentee();
  assert.equal((await a.post(`/groups/${id}/join`, { class_name: '25CTT1' })).status, 200);
  assert.equal((await a.post(`/groups/${id}/join`, { class_name: '25CTT1' })).status, 409);
  const m = await mentor();
  const rid = (await m.get(`/groups/${id}/requests`)).data.find((x) => x.user_id === a.user.id).id;
  await m.post(`/groups/${id}/requests/${rid}`, { action: 'approve' });
  assert.equal((await a.post(`/groups/${id}/join`, { class_name: '25CTT1' })).status, 409); // đã là thành viên
  const full = await b.post(`/groups/${id}/join`, { class_name: '25CTT1' });
  assert.equal(full.status, 409); assert.match(full.data.error, /đủ thành viên/);
  assert.equal((await a.post(`/groups/${id}/leave`)).status, 200);
  assert.equal((await leader.get(`/groups/${id}`)).data.students, 1);
  assert.equal((await b.post(`/groups/${id}/join`, { class_name: '25CTT1' })).status, 200);
});

test('Tranh chấp chỗ cuối: nhiều yêu cầu được duyệt cùng lúc khi còn 1 chỗ → chỉ 1 người vào', async () => {
  const leader = await newMentee();
  const id = await activeGroup(leader, { capacity: 2 });
  const racers = await Promise.all(Array.from({ length: 6 }, newMentee));
  await Promise.all(racers.map((c) => c.post(`/groups/${id}/join`, { class_name: '25CTT1' })));
  const m = await mentor();
  const reqs = (await m.get(`/groups/${id}/requests`)).data;
  assert.equal(reqs.length, 6);
  const results = await Promise.all(reqs.map((r) => m.post(`/groups/${id}/requests/${r.id}`, { action: 'approve' })));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.equal((await leader.get(`/groups/${id}`)).data.students, 2);
});

test('Mentor trưởng nhóm duy nhất không tự rời nhóm; mentor không tự xin vào nhóm', async () => {
  const id = await activeGroup(await newMentee());
  const m = await mentor();
  assert.equal((await m.post(`/groups/${id}/leave`)).status, 400);
  const m2 = await as('mentor2@studyconnect.local', 'Mentor@123');
  assert.equal((await m2.post(`/groups/${id}/join`, { class_name: '22CTT1' })).status, 403);
});

test('Mentee không sửa được thông tin nhóm; mentor trưởng nhóm & admin sửa được (môn học bị khóa)', async () => {
  const creator = await newMentee();
  const id = await activeGroup(creator, { capacity: 5 });
  const member = await newMentee();
  for (let i = 0; i < 2; i++) await joinApproved(await newMentee(), id);
  await joinApproved(member, id); // 4 SV: creator + 3
  assert.equal((await creator.put(`/groups/${id}`, { name: 'Mentee đổi tên' })).status, 403);
  assert.equal((await member.put(`/groups/${id}`, { capacity: 12 })).status, 403);
  const m2 = await as('mentor2@studyconnect.local', 'Mentor@123');
  assert.equal((await m2.put(`/groups/${id}`, { capacity: 12 })).status, 403); // mentor nhóm khác
  const m = await mentor();
  assert.equal((await m.put(`/groups/${id}`, { capacity: 3 })).status, 400);  // nhỏ hơn số SV hiện có
  assert.equal((await m.put(`/groups/${id}`, { capacity: 4, subject_code: 'MTH00003' })).status, 200);
  assert.equal((await (await admin()).put(`/groups/${id}`, { schedule_note: 'Tối T2' })).status, 200);
  const g = (await creator.get(`/groups/${id}`)).data;
  assert.equal(g.subject.code, 'CSC10012'); assert.equal(g.capacity, 4); assert.equal(g.schedule_note, 'Tối T2');
  assert.equal((await creator.del(`/groups/${id}`)).status, 403); // mentee không giải tán nhóm đã duyệt
});

test('Quyền trưởng nhóm chỉ chuyển giữa các mentor; gỡ mentor trưởng nhóm thì quyền tự chuyển', async () => {
  const creator = await newMentee();
  const id = await activeGroup(creator);
  const m = await mentor(); const m2 = await as('mentor2@studyconnect.local', 'Mentor@123');
  assert.equal((await m.post(`/groups/${id}/transfer`, { user_id: creator.user.id })).status, 400); // không chuyển cho mentee
  const a = await admin();
  assert.equal((await a.post(`/admin/groups/${id}/mentors`, { mentor_id: m2.user.id })).status, 200);
  assert.equal((await m2.get(`/groups/${id}`)).data.my_role, 'mentor');
  assert.equal((await m.post(`/groups/${id}/leave`)).status, 400); // phải chuyển quyền trước
  assert.equal((await m.post(`/groups/${id}/transfer`, { user_id: m2.user.id })).status, 200);
  assert.equal((await m2.get(`/groups/${id}`)).data.my_role, 'leader');
  assert.equal((await m.post(`/groups/${id}/leave`)).status, 200);
  // admin gỡ trưởng nhóm duy nhất => nhóm chưa có trưởng nhóm; thêm mentor mới thì mentor đó làm trưởng nhóm
  await a.del(`/admin/groups/${id}/mentors/${m2.user.id}`);
  assert.equal((await creator.get(`/groups/${id}`)).data.leader, null);
  await a.post(`/admin/groups/${id}/mentors`, { mentor_id: m.user.id });
  assert.equal((await creator.get(`/groups/${id}`)).data.leader.id, m.user.id);
});

// ---------------- Riêng tư nhóm (IDOR) ----------------
test('Người ngoài không đọc được thảo luận, tài liệu, lịch, danh sách thành viên', async () => {
  const leader = await newMentee(); const outsider = await newMentee();
  const id = await activeGroup(leader);
  await leader.post(`/groups/${id}/messages`, { content: 'Bí mật của nhóm' });
  const fd = new FormData(); fd.append('title', 'Đề cương'); fd.append('file', new Blob(['noi dung']), 'de-cuong.txt');
  assert.equal((await leader.req('POST', `/groups/${id}/documents`, null, { form: fd })).status, 201);
  const docs = (await leader.get(`/groups/${id}/documents`)).data;
  assert.equal((await outsider.get(`/groups/${id}/messages`)).status, 403);
  assert.equal((await outsider.get(`/groups/${id}/documents`)).status, 403);
  assert.equal((await outsider.get(`/groups/${id}/sessions`)).status, 403);
  assert.equal((await outsider.get(`/groups/${id}/requests`)).status, 403);
  assert.equal((await outsider.get(`/documents/${docs[0].id}/download`)).status, 403);
  assert.equal((await outsider.get(`/groups/${id}`)).data.members, undefined);
  const fd2 = new FormData(); fd2.append('file', new Blob(['x']), 'x.txt');
  assert.equal((await outsider.req('POST', `/groups/${id}/documents`, null, { form: fd2 })).status, 403);
  assert.equal((await (await admin()).get(`/groups/${id}/messages`)).status, 403);
});

test('Upload: chặn định dạng nguy hiểm', async () => {
  const leader = await newMentee();
  const id = await activeGroup(leader);
  const fd = new FormData(); fd.append('file', new Blob(['<script>alert(1)</script>']), 'xss.html');
  assert.equal((await leader.req('POST', `/groups/${id}/documents`, null, { form: fd })).status, 400);
});

test('Chỉ người gửi hoặc mentor của nhóm xóa được tin nhắn', async () => {
  const creator = await newMentee(); const a = await newMentee();
  const id = await activeGroup(creator);
  await joinApproved(a, id);
  const { data: msg } = await a.post(`/groups/${id}/messages`, { content: 'hello' });
  assert.equal((await creator.del(`/messages/${msg.id}`)).status, 403);
  assert.equal((await (await mentor()).del(`/messages/${msg.id}`)).status, 200);
});

test('Lịch học: mentee không tạo được; giờ kết thúc phải sau giờ bắt đầu', async () => {
  const creator = await newMentee();
  const id = await activeGroup(creator);
  const m = await mentor();
  const s = new Date(Date.now() + 86400000 * (2 + gseq)), e = new Date(s.getTime() + 7200000);
  assert.equal((await creator.post(`/groups/${id}/sessions`, { title: 'Buổi 1', start_at: s, end_at: e })).status, 403);
  assert.equal((await m.post(`/groups/${id}/sessions`, { title: 'Buổi 1', start_at: e, end_at: s })).status, 400);
  assert.equal((await m.post(`/groups/${id}/sessions`, { title: 'Buổi 1', start_at: s, end_at: e })).status, 201);
  assert.equal((await m.post(`/groups/${id}/sessions`, { title: 'Trùng', start_at: s, end_at: e })).status, 409);
});

// ---------------- Gợi ý nhóm ----------------
test('Gợi ý nhóm chỉ trả thông tin công khai, không gồm nhóm đã đầy/đã tham gia', async () => {
  const c = await as('mentee3@studyconnect.local', 'Mentee@123');
  const rec = (await c.get('/groups/recommended')).data;
  assert.ok(Array.isArray(rec));
  rec.forEach((g) => { assert.equal(g.members, undefined); assert.equal(g.my_role, null); assert.equal(g.is_full, false); });
});

// ---------------- Mentor ----------------
test('Mentee không tạo được bài hướng dẫn; mentor chỉ viết cho môn được duyệt', async () => {
  const mentee = await newMentee();
  assert.equal((await mentee.post('/guides', { title: 'Bài viết thử', content: 'x'.repeat(30), subject_id: 1 })).status, 403);
  const m = await mentor();
  assert.equal((await m.post('/guides', { title: 'Bài viết thử', content: 'x'.repeat(30), subject_id: 2 })).status, 403);
  assert.equal((await m.post('/guides', { title: 'Bài viết thử', content: 'x'.repeat(30), subject_id: 1 })).status, 201);
});

test('Kết nối mentor: mentor khác không trả lời hộ; chấp nhận kèm nhóm → mentor vào nhóm', async () => {
  const mentee = await newMentee();
  const id = await activeGroup(mentee);
  const m2 = await as('mentor2@studyconnect.local', 'Mentor@123'); // mentor2 dạy môn 2, 4
  const m1 = await mentor();
  assert.equal((await mentee.post('/mentor-requests', { mentor_id: m2.user.id, subject_id: 5, message: 'Nhờ chị hỗ trợ môn này ạ' })).status, 400);
  assert.equal((await mentee.post('/mentor-requests', { mentor_id: m2.user.id, subject_id: 2, group_id: 1, message: 'Mời vào nhóm không phải của em' })).status, 403);
  assert.equal((await mentee.post('/mentor-requests', { mentor_id: m2.user.id, subject_id: 2, group_id: id, message: 'Nhờ chị hỗ trợ thêm ạ' })).status, 201);
  const mine = (await m2.get('/mentor-requests')).data.find((r) => r.group_id === id);
  assert.equal((await m1.post(`/mentor-requests/${mine.id}/respond`, { action: 'accept' })).status, 403);
  const ok = await m2.post(`/mentor-requests/${mine.id}/respond`, { action: 'accept', reply: 'Ok em' });
  assert.equal(ok.data.joined_group, true);
  const g = (await mentee.get(`/groups/${id}`)).data;
  assert.equal(g.mentors, 2);
  assert.equal(g.students, 1); // mentor không chiếm chỗ của sinh viên
});

test('Chỉ admin cấp quyền mentor (bắt buộc chọn môn); không còn đơn tự đăng ký', async () => {
  const u = await newMentee();
  assert.equal((await u.post('/mentor-applications', { subject_ids: [1], reason: 'x'.repeat(30) })).status, 404);
  assert.equal((await u.patch(`/admin/users/${u.user.id}`, { role: 'mentor' })).status, 403);
  const m = await mentor();
  assert.equal((await m.patch(`/admin/users/${u.user.id}`, { role: 'mentor', subject_ids: [1] })).status, 403);
  const a = await admin();
  assert.equal((await a.patch(`/admin/users/${u.user.id}`, { role: 'mentor' })).status, 400);
  assert.equal((await a.patch(`/admin/users/${u.user.id}`, { role: 'mentor', subject_ids: [4] })).status, 200);
  const c2 = await as(u.user.email, 'Abcd1234');
  assert.equal(c2.user.role, 'mentor');
  assert.deepEqual(c2.user.subjects.map((x) => x.id), [4]);
});

test('Cấp quyền mentor cho mentee đang trong nhóm: chuyển thành mentor của nhóm, không chiếm chỗ SV', async () => {
  const creator = await newMentee();
  const id = await activeGroup(creator);
  const u = await newMentee();
  await joinApproved(u, id);
  assert.equal((await (await admin()).patch(`/admin/users/${u.user.id}`, { role: 'mentor', subject_ids: [1] })).status, 200);
  const g = (await creator.get(`/groups/${id}`)).data;
  assert.equal(g.members.find((m) => m.id === u.user.id).role, 'mentor');
  assert.equal(g.students, 1);
});

// ---------------- Báo cáo & quản trị ----------------
test('Báo cáo: không báo cáo nội dung không nhìn thấy, không báo cáo chính mình, không trùng', async () => {
  const leader = await newMentee(); const a = await newMentee(); const outsider = await newMentee();
  const id = await activeGroup(leader);
  await joinApproved(a, id);
  const { data: msg } = await leader.post(`/groups/${id}/messages`, { content: 'Nội dung vi phạm' });
  assert.equal((await outsider.post('/reports', { target_type: 'message', target_id: msg.id, reason: 'Muốn dò nội dung' })).status, 403);
  assert.equal((await leader.post('/reports', { target_type: 'message', target_id: msg.id, reason: 'Tự báo cáo mình' })).status, 400);
  assert.equal((await a.post('/reports', { target_type: 'message', target_id: msg.id, reason: 'Nội dung không phù hợp' })).status, 201);
  assert.equal((await a.post('/reports', { target_type: 'message', target_id: msg.id, reason: 'Nội dung không phù hợp' })).status, 409);
  const ad = await admin();
  const rp = (await ad.get('/admin/reports')).data.find((r) => r.target_type === 'message' && r.target_id === msg.id);
  assert.match(rp.target_snapshot, /Nội dung vi phạm/);
  assert.equal((await ad.post(`/admin/reports/${rp.id}`, { action: 'remove_content', note: 'Đã gỡ' })).status, 200);
  const msgs = (await a.get(`/groups/${id}/messages`)).data;
  assert.equal(msgs.find((m) => m.id === msg.id).is_deleted, 1);
});

test('Khóa tài khoản: phiên đang mở bị vô hiệu ngay', async () => {
  const victim = await newMentee();
  const admin = await as('admin@studyconnect.local', 'Admin@123');
  assert.equal((await admin.patch(`/admin/users/${victim.user.id}`, { is_locked: 1, reason: 'Spam' })).status, 200);
  assert.ok([401, 403].includes((await victim.get('/groups')).status));
  const again = new Client();
  assert.equal((await again.post('/auth/login', { email: victim.user.email, password: 'Abcd1234' })).status, 403);
});

test('Admin không tự khóa / tự hạ quyền; không hạ được admin cuối cùng', async () => {
  const admin = await as('admin@studyconnect.local', 'Admin@123');
  assert.equal((await admin.patch(`/admin/users/${admin.user.id}`, { is_locked: 1 })).status, 400);
  assert.equal((await admin.patch(`/admin/users/${admin.user.id}`, { role: 'mentee' })).status, 400);
});

test('Mentee/mentor bị chặn khỏi toàn bộ API quản trị', async () => {
  const c = await as('mentor@studyconnect.local', 'Mentor@123');
  for (const u of ['/admin/stats', '/admin/users', '/admin/reports', '/admin/audit-logs', '/admin/groups'])
    assert.equal((await c.get(u)).status, 403, u);
  assert.equal((await c.patch('/admin/users/4', { role: 'admin' })).status, 403);
});

test('Mật khẩu tạm: bắt buộc đổi trước khi dùng chức năng khác', async () => {
  const u = await newMentee();
  const admin = await as('admin@studyconnect.local', 'Admin@123');
  const { data: { temp_password } } = await admin.post(`/admin/users/${u.user.id}/reset-password`);
  const c = await as(u.user.email, temp_password);
  assert.equal((await c.get('/groups')).status, 403);
  assert.equal((await c.post('/auth/change-password', { old_password: temp_password, new_password: 'Moi12345' })).status, 200);
  assert.equal((await c.get('/groups')).status, 200);
});

test('Admin xử lý xong có ghi nhật ký', async () => {
  const admin = await as('admin@studyconnect.local', 'Admin@123');
  const logs = (await admin.get('/admin/audit-logs')).data;
  assert.ok(logs.some((l) => l.action === 'user.lock'));
});

// ---------------- Lọc ngôn từ tục tĩu trong thảo luận ----------------
test('Thảo luận: chặn tin nhắn tục (có dấu, không dấu, chèn ký tự, lặp chữ, tiếng Anh) và không lưu lại', async () => {
  const creator = await newMentee();
  const id = await activeGroup(creator);
  for (const bad of ['đụ má', 'Đ.M bài khó quá', 'd m m', 'vcl', 'ĐỊTMẸ', 'đéo hiểu', 'fuuuck', 'sh1t', 'óc chó thật']) {
    const u = await newMentee(); await joinApproved(u, id); // mỗi câu một người để không chạm ngưỡng tạm khóa
    const r = await u.post(`/groups/${id}/messages`, { content: bad });
    assert.equal(r.status, 400, bad); assert.match(r.data.error, /không phù hợp/);
  }
  // dừng lại trước khi bị khóa: các câu bình thường dễ bắt nhầm vẫn gửi được bằng tài khoản khác
  const ok = await newMentee(); await joinApproved(ok, id);
  for (const good of ['Buổi học hôm nay', 'đeo kính vào', 'các bạn ơi', 'lon nước', 'đĩa bài giảng', 'đụng lịch thi', 'môn VL', 'Mẹ mấy giờ về', 'quả óc chó', 'điểm giữa kỳ'])
    assert.equal((await ok.post(`/groups/${id}/messages`, { content: good })).status, 201, good);
  const msgs = (await ok.get(`/groups/${id}/messages`)).data;
  assert.ok(!msgs.some((m) => ['đụ má', 'vcl', 'fuuuck', 'sh1t'].includes(m.content))); // tin tục không được lưu
});

test('Thảo luận: vi phạm 3 lần trong 24h bị tạm khóa chat; mentor được thông báo', async () => {
  const creator = await newMentee();
  const id = await activeGroup(creator);
  const r1 = await creator.post(`/groups/${id}/messages`, { content: 'dcm' });
  assert.match(r1.data.error, /còn 2 lần/);
  await creator.post(`/groups/${id}/messages`, { content: 'vkl' });
  const r3 = await creator.post(`/groups/${id}/messages`, { content: 'đéo' });
  assert.match(r3.data.error, /tạm khóa/);
  assert.equal((await creator.post(`/groups/${id}/messages`, { content: 'Xin lỗi mọi người' })).status, 429);
  const notes = (await (await mentor()).get('/notifications')).data;
  assert.ok(notes.some((n) => /tạm khóa nhắn tin/.test(n.content)));
  const logs = (await (await admin()).get('/admin/moderation')).data.logs;
  assert.ok(logs.filter((l) => l.user_id === creator.user.id).length >= 3);
});

test('Admin thêm từ cấm riêng; người không phải admin không thêm được', async () => {
  const creator = await newMentee();
  const id = await activeGroup(creator);
  assert.equal((await creator.post('/admin/banned-words', { word: 'tuxtux' })).status, 403);
  assert.equal((await creator.post(`/groups/${id}/messages`, { content: 'đồ tuxtux' })).status, 201);
  const a = await admin();
  assert.equal((await a.post('/admin/banned-words', { word: 'Tuxtux' })).status, 201);
  assert.equal((await a.post('/admin/banned-words', { word: 'tuxtux' })).status, 409);
  assert.equal((await creator.post(`/groups/${id}/messages`, { content: 'đồ TUXTUX' })).status, 400);
  assert.deepEqual((await a.post('/admin/moderation/check', { text: 'tuxtux' })).data.matched, ['tuxtux']);
});

// ---------------- Gợi ý chủ đề ôn tập, sức khỏe hệ thống, chịu lỗi ----------------
test('Gợi ý chủ đề: chỉ thành viên xem; chủ đề đã lên lịch không còn được gợi ý', async () => {
  const creator = await newMentee(); const outsider = await newMentee();
  const id = await activeGroup(creator);
  assert.equal((await outsider.get(`/groups/${id}/topics`)).status, 403);
  const before = (await creator.get(`/groups/${id}/topics`)).data;
  assert.ok(before.next.length > 0);
  const first = before.next[0].title;
  const s = new Date(Date.now() + 86400000 * 40 + gseq * 3600000 * 3), e = new Date(s.getTime() + 3600000);
  assert.equal((await (await mentor()).post(`/groups/${id}/sessions`, { title: `Ôn ${first}`, start_at: s, end_at: e })).status, 201);
  const after = (await creator.get(`/groups/${id}/topics`)).data;
  assert.ok(!after.next.some((t) => t.title === first));
  assert.equal(after.all.find((t) => t.title === first).covered, true);
});

test('Chủ đề môn học: chỉ mentor của môn hoặc admin được thêm', async () => {
  const mentee = await newMentee();
  assert.equal((await mentee.post('/subjects/1/topics', { title: 'Con trỏ hàm' })).status, 403);
  const m2 = await as('mentor2@studyconnect.local', 'Mentor@123');
  assert.equal((await m2.post('/subjects/5/topics', { title: 'Con trỏ hàm' })).status, 403); // không dạy môn 5
  assert.equal((await (await mentor()).post('/subjects/1/topics', { title: 'Con trỏ hàm' })).status, 201);
  assert.equal((await (await mentor()).post('/subjects/1/topics', { title: 'Con trỏ hàm' })).status, 409);
  assert.ok((await mentee.get('/subjects/1/topics')).data.topics.some((t) => t.title === 'Con trỏ hàm'));
});

test('Chịu lỗi: dịch vụ gợi ý (AI) lỗi thì vẫn có gợi ý dự phòng và vẫn tìm/tham gia nhóm được', async () => {
  const c = await newMentee();
  app.locals.scorer = () => { throw new Error('AI service down'); };
  try {
    const rec = await c.get('/groups/recommended');
    assert.equal(rec.status, 200);
    assert.ok(rec.data.length > 0);
    assert.ok(rec.data.every((g) => g.why.includes('Nhóm phổ biến') && g.members === undefined));
    assert.equal((await c.get('/groups?subject_id=1')).status, 200);
    assert.equal((await c.post(`/groups/${rec.data[0].id}/join`, { class_name: '26CTT1' })).status, 200);
  } finally { delete app.locals.scorer; }
});

test('Kiểm tra sức khỏe hệ thống', async () => {
  const r = await fetch(base + '/health');
  assert.equal(r.status, 200);
  assert.equal((await r.json()).db, 'ok');
});

// ---------------- Chặn từ tục trên toàn bộ web ----------------
test('Chặn từ tục ở mọi ô nhập: đăng ký, hồ sơ, đề nghị nhóm, xin vào nhóm, kết nối, hướng dẫn, báo cáo, lịch học', async () => {
  const c = new Client();
  const reg = await c.post('/auth/register', { email: 'tuc@test.vn', password: 'Abcd1234', full_name: 'Thằng ngu', student_code: 'TUC01', cohort: Y });
  assert.equal(reg.status, 400); assert.match(reg.data.error, /Họ tên/);

  const u = await newMentee();
  assert.equal((await u.put('/me', { full_name: 'SV Test', bio: 'đéo thích học' })).status, 400);
  const bad = await u.post('/groups', groupBody({ description: 'Nhóm ôn thi vcl, vào nhanh lên các bạn ơi' }));
  assert.equal(bad.status, 400); assert.match(bad.data.error, /Mô tả/);
  assert.equal((await u.post('/groups', groupBody({ name: 'Nhóm đ.m' }))).status, 400);

  const id = await activeGroup(await newMentee());
  assert.equal((await u.post(`/groups/${id}/join`, { class_name: '26CTT1', message: 'cho vào đi dcm' })).status, 400);
  assert.equal((await u.post('/mentor-requests', { mentor_id: 2, subject_id: 1, message: 'anh ơi giúp em với, đụ má khó quá' })).status, 400);
  assert.equal((await u.post('/reports', { target_type: 'group', target_id: id, reason: 'nhóm này như lồn' })).status, 400);
  const m = await mentor();
  assert.equal((await m.post('/guides', { title: 'Mẹo ôn thi', content: 'Học thuộc đi, đéo cần hiểu đâu các em nhé', subject_id: 1 })).status, 400);
  const s = new Date(Date.now() + 86400000 * 60), e = new Date(s.getTime() + 3600000);
  assert.equal((await m.post(`/groups/${id}/sessions`, { title: 'Ôn vcl', start_at: s, end_at: e })).status, 400);
  const fd = new FormData(); fd.append('title', 'đề thi'); fd.append('file', new Blob(['x']), 'de-dit-me.txt');
  assert.equal((await m.req('POST', `/groups/${id}/documents`, null, { form: fd })).status, 400);
  // Nội dung sạch vẫn qua; mật khẩu không bị quét
  assert.equal((await u.put('/me', { full_name: 'SV Test', bio: 'Thích học cấu trúc dữ liệu' })).status, 200);
  const logs = (await (await admin()).get('/admin/moderation')).data.logs;
  assert.ok(logs.some((l) => l.source === 'Đề nghị lập nhóm'));
  assert.ok(logs.some((l) => l.source === 'Đăng ký tài khoản' && l.user_id === null));
});

// ---------------- Kết nối hai chiều ----------------
test('Mentor mời mentee trong nhóm mình hướng dẫn; mentee chấp nhận; không mời được người ngoài nhóm', async () => {
  const creator = await newMentee();
  const id = await activeGroup(creator);
  const stranger = await newMentee();
  const m = await mentor();
  assert.equal((await m.post('/mentor-invites', { mentee_id: stranger.user.id, subject_id: 1, message: 'Chào em, anh có thể hỗ trợ em.' })).status, 403);
  const list = (await m.get('/mentees')).data.mentees;
  assert.ok(list.some((x) => x.id === creator.user.id && x.group_id === id && x.connection === 'none'));
  assert.equal((await m.post('/mentor-invites', { mentee_id: creator.user.id, subject_id: 1, message: 'Chào em, anh có thể hỗ trợ em.' })).status, 201);
  assert.equal((await m.post('/mentor-invites', { mentee_id: creator.user.id, subject_id: 1, message: 'Chào em, anh có thể hỗ trợ em.' })).status, 409);
  // mentee không gửi trùng chiều ngược lại khi đang có lời mời
  assert.equal((await creator.post('/mentor-requests', { mentor_id: m.user.id, subject_id: 1, message: 'Em muốn kết nối với anh ạ' })).status, 409);
  const inv = (await creator.get('/mentor-requests')).data.find((x) => x.mentor_id === m.user.id && x.status === 'pending');
  assert.equal(inv.direction, 'received');
  assert.equal((await m.post(`/mentor-requests/${inv.id}/respond`, { action: 'accept' })).status, 403); // người gửi không tự chấp nhận
  assert.equal((await creator.post(`/mentor-requests/${inv.id}/respond`, { action: 'accept', reply: 'Dạ em cảm ơn anh' })).status, 200);
  assert.equal((await m.get('/mentees')).data.mentees.find((x) => x.id === creator.user.id).connection, 'connected');
  assert.equal((await creator.post(`/mentor-requests/${inv.id}/end`)).status, 200);
});

// ---------------- Tin nhắn riêng ----------------
test('Tin nhắn riêng: chỉ nhắn được khi đã kết nối hoặc cùng nhóm; người ngoài không đọc được', async () => {
  const a = await newMentee(); const b = await newMentee(); const stranger = await newMentee();
  const id = await activeGroup(a);
  await joinApproved(b, id);
  assert.equal((await a.post(`/dm/${b.user.id}`, { content: 'Chào bạn, tối nay ôn bài không?' })).status, 201);
  assert.equal((await stranger.post(`/dm/${a.user.id}`, { content: 'Xin chào' })).status, 403);
  assert.equal((await stranger.get(`/dm/${a.user.id}`)).status, 403);
  assert.equal((await (await admin()).post(`/dm/${a.user.id}`, { content: 'Xin chào' })).status, 403);
  const meB = (await b.get('/auth/me')).data.user;
  assert.equal(meB.dm_unread, 1);
  const conv = (await b.get(`/dm/${a.user.id}`)).data;
  assert.equal(conv.messages.at(-1).content, 'Chào bạn, tối nay ôn bài không?');
  assert.equal((await b.get('/auth/me')).data.user.dm_unread, 0); // đã đọc
  assert.ok((await b.get('/dm')).data.some((x) => x.id === a.user.id && x.same_group));
});

test('Tin nhắn riêng: chặn từ tục, chặn người dùng, báo cáo tin nhắn', async () => {
  const a = await newMentee(); const b = await newMentee();
  const id = await activeGroup(a);
  await joinApproved(b, id);
  const bad = await a.post(`/dm/${b.user.id}`, { content: 'mày ngu vcl' });
  assert.equal(bad.status, 400); assert.match(bad.data.error, /còn 2 lần/);
  const { data: msg } = await a.post(`/dm/${b.user.id}`, { content: 'Mai nộp bài chưa?' });
  // chỉ người nhận báo cáo được
  assert.equal((await a.post('/reports', { target_type: 'dm', target_id: msg.id, reason: 'Thử báo cáo tin của chính mình' })).status, 404);
  assert.equal((await b.post('/reports', { target_type: 'dm', target_id: msg.id, reason: 'Làm phiền mình liên tục' })).status, 201);
  // b chặn a => a không nhắn được nữa
  assert.equal((await b.post(`/dm/${a.user.id}/block`)).status, 200);
  assert.equal((await a.post(`/dm/${b.user.id}`, { content: 'Alo' })).status, 403);
  assert.equal((await b.del(`/dm/${a.user.id}/block`)).status, 200);
  assert.equal((await a.post(`/dm/${b.user.id}`, { content: 'Alo' })).status, 201);
});

// ---------------- Lịch rảnh & gợi ý khung giờ ----------------
test('Lịch rảnh: lưu của mình, kiểm tra ô hợp lệ; chỉ thành viên xem lịch của nhóm; có gợi ý khung giờ', async () => {
  const a = await newMentee(); const b = await newMentee(); const outsider = await newMentee();
  const id = await activeGroup(a);
  await joinApproved(b, id);
  assert.equal((await a.put('/me/availability', { slots: ['9-99'] })).status, 400);
  assert.equal((await a.put('/me/availability', { slots: ['3-19', '3-20', '3-21', '5-8'] })).status, 200);
  assert.equal((await b.put('/me/availability', { slots: ['3-19', '3-20', '6-10'] })).status, 200);
  assert.deepEqual((await a.get('/me/availability')).data.slots, ['3-19', '3-20', '3-21', '5-8']);
  assert.equal((await outsider.get(`/groups/${id}/availability`)).status, 403);
  assert.equal((await (await admin()).get(`/groups/${id}/availability`)).status, 403);
  const d = (await b.get(`/groups/${id}/availability`)).data;
  assert.ok(d.members.some((m) => m.id === a.user.id && m.has_set));
  const top = d.suggestions[0];
  assert.deepEqual([top.day, top.start, top.end, top.students], [3, 19, 21, 2]); // T4 19–21h: cả 2 SV rảnh
  assert.equal((await (await admin()).put('/me/availability', { slots: ['1-8'] })).status, 403);
});

// ---------------- Gửi file trong tin nhắn riêng ----------------
test('Tin nhắn riêng: gửi file, chỉ 2 người tải được, chặn định dạng/tên file tục, thu hồi thì file bị xóa', async () => {
  const a = await newMentee(); const b = await newMentee(); const stranger = await newMentee();
  const id = await activeGroup(a);
  await joinApproved(b, id);
  const send = (c, to, name, body = 'noi dung', caption) => {
    const fd = new FormData(); fd.append('file', new Blob([body]), name); if (caption) fd.append('content', caption);
    return c.req('POST', `/dm/${to}/files`, null, { form: fd });
  };
  assert.equal((await send(stranger, a.user.id, 'x.txt')).status, 403);              // không được nhắn => không gửi file được
  assert.equal((await send(a, b.user.id, 'virus.exe')).status, 400);                 // định dạng cấm
  assert.equal((await send(a, b.user.id, 'de-thi-vcl.pdf')).status, 400);            // tên file tục
  const ok = await send(a, b.user.id, 'Đề cương CTDL.pdf', '%PDF-1.4', 'Tài liệu ôn nè');
  assert.equal(ok.status, 201);
  const conv = (await b.get(`/dm/${a.user.id}`)).data;
  const msg = conv.messages.find((m) => m.id === ok.data.id);
  assert.equal(msg.file_name, 'Đề cương CTDL.pdf'); assert.equal(msg.content, 'Tài liệu ôn nè');
  const dl = await fetch(`${base}/dm/files/${msg.id}`, { headers: { Cookie: b.cookie } });
  assert.equal(dl.status, 200); assert.match(dl.headers.get('content-disposition'), /attachment/);
  assert.equal((await fetch(`${base}/dm/files/${msg.id}`, { headers: { Cookie: stranger.cookie } })).status, 404);
  // ảnh xem trước inline với Content-Type cố định
  const img = await send(a, b.user.id, 'so-do.png', 'PNG');
  const pv = await fetch(`${base}/dm/files/${img.data.id}?inline=1`, { headers: { Cookie: b.cookie } });
  assert.equal(pv.headers.get('content-type'), 'image/png'); assert.equal(pv.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await a.del(`/dm/messages/${msg.id}`)).status, 200);
  assert.equal((await fetch(`${base}/dm/files/${msg.id}`, { headers: { Cookie: b.cookie } })).status, 404);
});

test('Tài liệu nhóm: giữ đúng tên file tiếng Việt', async () => {
  const a = await newMentee();
  const id = await activeGroup(a);
  const fd = new FormData(); fd.append('file', new Blob(['x']), 'Bài tập con trỏ – tuần 3.docx');
  assert.equal((await a.req('POST', `/groups/${id}/documents`, null, { form: fd })).status, 201);
  assert.equal((await a.get(`/groups/${id}/documents`)).data[0].original_name, 'Bài tập con trỏ – tuần 3.docx');
});
