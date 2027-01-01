// Cơ sở dữ liệu SQLite (dùng module node:sqlite có sẵn trong Node >= 22.13, không cần biên dịch native)
const path = require('node:path');
const fs = require('node:fs');
const bcrypt = require('bcryptjs');

process.removeAllListeners('warning'); // ẩn ExperimentalWarning của node:sqlite
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'studyconnect.db');

const SCHEMA_VERSION = 4;
let db = new DatabaseSync(DB_FILE);
{
  // CSDL tạo bởi phiên bản cũ (lược đồ khác) => sao lưu rồi tạo mới
  const ver = db.prepare('PRAGMA user_version').get().user_version;
  const hasUsers = db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table' AND name='users'").get().c;
  if (hasUsers && ver < SCHEMA_VERSION) {
    db.close();
    const backup = DB_FILE.replace(/\.db$/, '') + `.v${ver}-backup-${Date.now()}.db`;
    fs.renameSync(DB_FILE, backup);
    ['-wal', '-shm'].forEach((x) => fs.rmSync(DB_FILE + x, { force: true }));
    console.log(`[db] Lược đồ đã thay đổi — CSDL cũ được sao lưu tại ${backup}`);
    db = new DatabaseSync(DB_FILE);
  }
}
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  student_code TEXT NOT NULL UNIQUE,
  cohort INTEGER NOT NULL,                    -- năm nhập học (khóa)
  role TEXT NOT NULL DEFAULT 'mentee' CHECK (role IN ('mentee','mentor','admin')),
  bio TEXT NOT NULL DEFAULT '',
  is_locked INTEGER NOT NULL DEFAULT 0,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS subjects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  credits INTEGER NOT NULL CHECK (credits BETWEEN 1 AND 10),
  is_active INTEGER NOT NULL DEFAULT 1
);

-- Môn học quan tâm (mentee) / môn có thể hướng dẫn (mentor)
CREATE TABLE IF NOT EXISTS user_subjects (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, subject_id)
);

CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  subject_id INTEGER REFERENCES subjects(id),  -- gán khi admin duyệt (tạo môn mới nếu chưa có)
  subject_code TEXT NOT NULL,                  -- thông tin môn do người tạo nhóm khai báo
  subject_name TEXT NOT NULL,
  credits INTEGER NOT NULL CHECK (credits BETWEEN 1 AND 10),
  semester TEXT NOT NULL,                      -- VD: HK1 2026-2027
  lecturer TEXT NOT NULL,                      -- giảng viên phụ trách
  course_class TEXT NOT NULL DEFAULT '',       -- lớp học phần (nếu có)
  description TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity BETWEEN 2 AND 12),
  schedule_note TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, -- mentee đề nghị lập nhóm
  leader_id INTEGER REFERENCES users(id) ON DELETE SET NULL,          -- trưởng nhóm = mentor (gán khi admin duyệt)
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','hidden','rejected')),
  admin_note TEXT NOT NULL DEFAULT '',
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('leader','member','mentor')), -- leader = mentor trưởng nhóm; mentor = mentor phụ; member = sinh viên
  class_name TEXT NOT NULL DEFAULT '',       -- lớp đang học của thành viên
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (group_id, user_id)            -- chặn 1 SV tham gia cùng nhóm 2 lần
);

CREATE TABLE IF NOT EXISTS join_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  class_name TEXT NOT NULL,                  -- lớp đang học (bắt buộc)
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pending_join ON join_requests(group_id, user_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  is_deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL,
  mime TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS study_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS mentor_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mentee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mentor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id),
  group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
  message TEXT NOT NULL,
  reply TEXT NOT NULL DEFAULT '',
  initiated_by TEXT NOT NULL DEFAULT 'mentee' CHECK (initiated_by IN ('mentee','mentor')), -- ai gửi lời mời kết nối
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','cancelled','ended')),
  ended_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Tin nhắn riêng 1-1 (chỉ giữa người đã kết nối mentor-mentee hoặc cùng nhóm học)
CREATE TABLE IF NOT EXISTS direct_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  is_deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Chặn người dùng: người bị chặn không nhắn tin riêng được cho người chặn
-- Lịch rảnh trong tuần của mỗi người (dùng chung cho mọi nhóm). slots: JSON mảng "thứ-giờ", VD ["2-19","2-20"]
CREATE TABLE IF NOT EXISTS user_availability (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  slots TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (blocker_id, blocked_id)
);

CREATE TABLE IF NOT EXISTS guides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mentor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  is_hidden INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('group','message','document','user','guide','dm')),
  target_id INTEGER NOT NULL,
  target_snapshot TEXT NOT NULL DEFAULT '',  -- bản sao nội dung bị báo cáo, để admin xử lý mà không cần đọc toàn bộ nhóm
  target_owner_id INTEGER,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','resolved','dismissed')),
  admin_note TEXT NOT NULL DEFAULT '',
  handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pending_report ON reports(reporter_id, target_type, target_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  link TEXT NOT NULL DEFAULT '',
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Từ cấm bổ sung do admin quản lý (ngoài danh sách mặc định trong src/moderation.js)
CREATE TABLE IF NOT EXISTS banned_words (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  word TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Nhật ký tin nhắn bị chặn vì ngôn từ không phù hợp
CREATE TABLE IF NOT EXISTS moderation_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,  -- NULL nếu chưa đăng nhập (VD form đăng ký)
  group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'Thảo luận nhóm',           -- nơi phát hiện vi phạm
  content TEXT NOT NULL,
  matched TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Chủ đề ôn tập theo môn (dùng để gợi ý chủ đề cho nhóm). Mentor của môn hoặc admin quản lý.
CREATE TABLE IF NOT EXISTS subject_topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (subject_id, title)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// Chỉ mục tăng tốc các truy vấn thường dùng (tìm nhóm, tải tin nhắn, thông báo...) — mục tiêu phản hồi < 2 giây
db.exec(`
CREATE INDEX IF NOT EXISTS idx_groups_status_subject ON groups(status, subject_id);
CREATE INDEX IF NOT EXISTS idx_groups_created_by ON groups(created_by);
CREATE INDEX IF NOT EXISTS idx_gm_user ON group_members(user_id);
CREATE INDEX IF NOT EXISTS idx_messages_group ON messages(group_id, id);
CREATE INDEX IF NOT EXISTS idx_join_requests_group ON join_requests(group_id, status);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_study_sessions_group ON study_sessions(group_id, start_at);
CREATE INDEX IF NOT EXISTS idx_documents_group ON documents(group_id);
CREATE INDEX IF NOT EXISTS idx_modlogs_user ON moderation_logs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_dm_pair ON direct_messages(sender_id, recipient_id, id);
CREATE INDEX IF NOT EXISTS idx_dm_recipient ON direct_messages(recipient_id, is_read);
CREATE INDEX IF NOT EXISTS idx_mentor_requests_pair ON mentor_requests(mentee_id, mentor_id, status);
`);

// Bổ sung cột mới cho CSDL đã có (không mất dữ liệu)
function addColumn(table, column, def) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
}
addColumn('direct_messages', 'file_name', "TEXT");     // tên file gốc (đính kèm)
addColumn('direct_messages', 'file_stored', "TEXT");   // tên lưu ngẫu nhiên trên server
addColumn('direct_messages', 'file_size', "INTEGER");

db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);

/** Chạy fn trong một transaction ghi độc quyền (BEGIN IMMEDIATE) — chống race condition khi giành chỗ cuối. */
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// Chủ đề ôn tập mẫu theo mã môn (chỉ thêm khi môn chưa có chủ đề nào)
const DEFAULT_TOPICS = {
  CSC10012: ['Hàm và truyền tham số', 'Con trỏ cơ bản', 'Cấp phát động', 'Mảng hai chiều', 'Struct', 'Đệ quy', 'Xử lý file', 'Giải đề thi'],
  MTH00003: ['Giới hạn và liên tục', 'Đạo hàm', 'Ứng dụng đạo hàm', 'Tích phân', 'Ứng dụng tích phân', 'Chuỗi số', 'Giải đề thi'],
  CSC10001: ['Tổng quan ngành CNTT', 'Hệ điều hành và dòng lệnh', 'Git cơ bản', 'Mạng máy tính', 'Đạo đức nghề nghiệp'],
  CSC10004: ['Độ phức tạp thuật toán', 'Sắp xếp', 'Danh sách liên kết', 'Ngăn xếp và hàng đợi', 'Cây nhị phân tìm kiếm', 'Bảng băm', 'Đồ thị'],
  CSC13002: ['Quy trình phần mềm', 'Phân tích yêu cầu', 'Thiết kế', 'Kiểm thử', 'Quản lý dự án', 'Git và CI/CD'],
};
function seedTopics() {
  const ins = db.prepare('INSERT OR IGNORE INTO subject_topics (subject_id,title,position) VALUES (?,?,?)');
  for (const [code, list] of Object.entries(DEFAULT_TOPICS)) {
    const sub = db.prepare('SELECT id FROM subjects WHERE code=?').get(code);
    if (!sub || db.prepare('SELECT 1 FROM subject_topics WHERE subject_id=?').get(sub.id)) continue;
    list.forEach((t, i) => ins.run(sub.id, t, i + 1));
  }
}

function seed() {
  const count = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (count > 0) { seedTopics(); return; }
  const pw = (p) => bcrypt.hashSync(p, 10);
  const Y = new Date().getFullYear();
  tx(() => {
    const subj = db.prepare('INSERT INTO subjects (code, name, credits) VALUES (?,?,?)');
    [
      ['CSC10012', 'Kỹ thuật lập trình', 4],
      ['MTH00003', 'Vi tích phân 1B', 3],
      ['CSC10001', 'Nhập môn Công nghệ thông tin', 4],
      ['CSC10004', 'Cấu trúc dữ liệu và giải thuật', 4],
      ['CSC13002', 'Nhập môn Công nghệ phần mềm', 4],
    ].forEach((s) => subj.run(...s));

    const u = db.prepare('INSERT INTO users (email,password_hash,full_name,student_code,cohort,role,bio) VALUES (?,?,?,?,?,?,?)');
    // Khi triển khai công khai, đặt biến môi trường ADMIN_PASSWORD để không dùng mật khẩu mẫu
    u.run('admin@studyconnect.local', pw(process.env.ADMIN_PASSWORD || 'Admin@123'), 'Quản trị viên', 'ADMIN001', Y - 6, 'admin', 'Tài khoản quản trị hệ thống');
    u.run('mentor@studyconnect.local', pw('Mentor@123'), 'Trần Minh Khoa', '21120001', Y - 4, 'mentor', 'SV năm 4 ngành KTPM, từng làm trợ giảng KTLT.');
    u.run('mentor2@studyconnect.local', pw('Mentor@123'), 'Lê Thu Hà', '22120002', Y - 3, 'mentor', 'SV năm 3, thích Toán và CTDL.');
    u.run('mentee@studyconnect.local', pw('Mentee@123'), 'Nguyễn Văn An', '25120001', Y, 'mentee', 'SV năm nhất, cần ôn KTLT.');
    u.run('mentee2@studyconnect.local', pw('Mentee@123'), 'Phạm Thị Bình', '25120002', Y, 'mentee', '');
    u.run('mentee3@studyconnect.local', pw('Mentee@123'), 'Võ Quốc Cường', '25120003', Y, 'mentee', '');

    const us = db.prepare('INSERT INTO user_subjects VALUES (?,?)');
    [[2, 1], [2, 3], [2, 5], [3, 2], [3, 4], [4, 1], [4, 2], [5, 1], [6, 3]].forEach((x) => us.run(...x));

    const g = db.prepare(`INSERT INTO groups (name,subject_id,subject_code,subject_name,credits,semester,lecturer,course_class,description,capacity,schedule_note,created_by,leader_id,status,reviewed_by,reviewed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))`);
    const gm = db.prepare('INSERT INTO group_members (group_id,user_id,role,class_name) VALUES (?,?,?,?)');
    const HK = `HK1 ${Y}-${Y + 1}`;
    const C = (n) => `${Y % 100}CTT${n}`;
    // Nhóm đã duyệt: mentor phụ trách là trưởng nhóm, người đề nghị là thành viên
    g.run('Ôn tập con trỏ', 1, 'CSC10012', 'Kỹ thuật lập trình', 4, HK, 'ThS. Nguyễn Văn Minh', C(1), 'Cùng luyện bài tập con trỏ, cấp phát động trước giữa kỳ.', 8, 'Tối T3, T5 (19:00–21:00)', 4, 2, 'active', 1);
    gm.run(1, 2, 'leader', ''); gm.run(1, 4, 'member', C(1)); gm.run(1, 5, 'member', C(2));
    g.run('Ôn thi cuối kỳ Vi tích phân', 2, 'MTH00003', 'Vi tích phân 1B', 3, HK, 'TS. Lê Hoàng Nam', '', 'Giải đề các năm trước, chia nhau phần tích phân.', 6, 'Sáng CN (8:00–10:00)', 5, 3, 'active', 1);
    gm.run(2, 3, 'leader', ''); gm.run(2, 5, 'member', C(2)); gm.run(2, 4, 'member', C(1));
    g.run('Nhập môn CNTT — ôn lý thuyết & Git', 3, 'CSC10001', 'Nhập môn Công nghệ thông tin', 4, HK, 'ThS. Trần Thị Hoa', '', 'Ôn lý thuyết + bài tập Git, có mentor năm 4 hỗ trợ.', 12, 'Chiều T7', 6, 2, 'active', 1);
    gm.run(3, 2, 'leader', ''); gm.run(3, 6, 'member', C(3));
    // Nhóm đang chờ admin duyệt — đề xuất một môn chưa có trong hệ thống (chưa có trưởng nhóm)
    g.run('Ôn Hệ điều hành giữa kỳ', null, 'CSC10007', 'Hệ điều hành', 4, HK, 'TS. Phạm Quốc Huy', '', 'Ôn lập lịch CPU, đồng bộ hóa, quản lý bộ nhớ; giải bài tập chương 3–5.', 6, 'Tối T6', 4, null, 'pending', null);
    db.prepare("UPDATE groups SET reviewed_at=NULL WHERE status='pending'").run();
    gm.run(4, 4, 'member', C(1));
    // Kết nối mẫu: mentee An đã kết nối mentor Khoa; mentor Hà mời mentee Cường (đang chờ)
    db.prepare("INSERT INTO mentor_requests (mentee_id,mentor_id,subject_id,message,reply,initiated_by,status) VALUES (4,2,1,'Anh hướng dẫn em thêm phần con trỏ được không ạ?','Ok em, nhắn anh khi cần nhé.','mentee','accepted')").run();
    db.prepare("INSERT INTO mentor_requests (mentee_id,mentor_id,subject_id,message,initiated_by) VALUES (6,3,2,'Chị thấy em đang học Vi tích phân, cần hỗ trợ thì kết nối với chị nhé.','mentor')").run();
    db.prepare('INSERT INTO direct_messages (sender_id,recipient_id,content) VALUES (4,2,?)').run('Anh ơi bài con trỏ hai chiều câu 3 em chưa hiểu ạ.');
    db.prepare('INSERT INTO direct_messages (sender_id,recipient_id,content) VALUES (2,4,?)').run('Em vẽ sơ đồ bộ nhớ ra trước nhé, tối nay anh giải thích.');
    // Lịch rảnh mẫu (thứ 2=1 … CN=7; giờ bắt đầu 7..21) để thấy ngay bảng màu của nhóm "Ôn tập con trỏ"
    const av = db.prepare('INSERT INTO user_availability (user_id,slots) VALUES (?,?)');
    const range = (d, from, to) => Array.from({ length: to - from }, (_, i) => `${d}-${from + i}`);
    av.run(2, JSON.stringify([...range(2, 19, 22), ...range(4, 19, 22), ...range(6, 14, 17)]));          // mentor Khoa
    av.run(4, JSON.stringify([...range(2, 18, 22), ...range(4, 19, 21), ...range(7, 8, 11)]));           // An
    av.run(5, JSON.stringify([...range(2, 19, 21), ...range(3, 19, 21), ...range(4, 20, 22), ...range(7, 9, 11)])); // Bình
    // Một yêu cầu tham gia đang chờ mentor duyệt
    db.prepare('INSERT INTO join_requests (group_id,user_id,class_name,message) VALUES (?,?,?,?)').run(1, 6, `${Y % 100}CTT3`, 'Em muốn ôn thêm phần con trỏ hai chiều ạ.');
    db.prepare('INSERT INTO messages (group_id,user_id,content) VALUES (?,?,?)').run(1, 4, 'Chào mọi người, tối thứ 3 mình bắt đầu từ chương con trỏ nhé!');
    db.prepare('INSERT INTO messages (group_id,user_id,content) VALUES (?,?,?)').run(1, 2, 'Anh sẽ gửi bộ bài tập con trỏ hai chiều lên mục Tài liệu.');
    db.prepare('INSERT INTO guides (mentor_id,subject_id,title,content) VALUES (?,?,?,?)').run(2, 1,
      'Lộ trình ôn KTLT trong 3 tuần',
      'Tuần 1: Hàm, tham chiếu, con trỏ cơ bản.\nTuần 2: Cấp phát động, mảng 2 chiều, struct.\nTuần 3: Đệ quy, file, giải đề.\n\nMẹo: tự vẽ sơ đồ bộ nhớ cho mỗi bài con trỏ.');
  });
  seedTopics();
  console.log('[seed] Đã tạo dữ liệu mẫu.');
}

module.exports = { db, tx, seed, DATA_DIR };
