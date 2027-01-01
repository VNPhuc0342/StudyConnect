// Tải file lên — dùng chung cho tài liệu nhóm và tin nhắn riêng (Reusability).
// An toàn: tên lưu ngẫu nhiên (không ghi đè / path traversal), giới hạn dung lượng, chỉ định dạng cho phép,
// tải về luôn dạng attachment (trừ ảnh xem trước với Content-Type cố định theo đuôi file).
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const multer = require('multer');
const { DATA_DIR } = require('./db');
const L = require('./lib');

const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const ALLOWED_EXT = ['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.txt', '.md', '.zip', '.png', '.jpg', '.jpeg', '.c', '.cpp', '.h', '.py', '.java'];
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
const MAX_FILE = 10 * 1024 * 1024;

const uploader = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: MAX_FILE, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXT.includes(ext)) return cb(L.bad(`Định dạng ${ext || '(không rõ)'} không được phép.`));
    cb(null, true);
  },
});

/** Nhận 1 file ở trường "file"; lỗi được đổi sang thông báo tiếng Việt */
function receiveFile(req, res) {
  return new Promise((resolve, reject) => {
    uploader.single('file')(req, res, (err) => {
      if (!err) return resolve(req.file || null);
      if (err.code === 'LIMIT_FILE_SIZE') return reject(L.bad('File vượt quá 10MB.'));
      reject(err.status ? err : L.bad(err.message));
    });
  });
}

const filePath = (stored) => path.join(UPLOAD_DIR, path.basename(stored));
const removeFile = (stored) => { if (stored) fs.rm(filePath(stored), { force: true }, () => {}); };
/** Trình duyệt gửi tên file dạng UTF-8 nhưng thư viện đọc theo latin1 => đổi lại để giữ tiếng Việt ("Đề cương.pdf") */
function fixEncoding(name) {
  const s = String(name || 'file');
  if (!/[\u0080-\u00ff]/.test(s)) return s;            // chỉ có ASCII hoặc đã là UTF-8 đúng
  const decoded = Buffer.from(s, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? s : decoded;
}
const safeOriginalName = (name) => path.basename(fixEncoding(name)).normalize('NFC').slice(0, 200);
const isImage = (name) => !!IMAGE_TYPES[path.extname(name || '').toLowerCase()];

/** Gửi file cho người dùng; inline=true chỉ áp dụng cho ảnh (xem trước trong khung chat) */
function sendFile(res, stored, originalName, { inline = false } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const ext = path.extname(originalName).toLowerCase();
  if (inline && IMAGE_TYPES[ext]) {
    res.setHeader('Content-Type', IMAGE_TYPES[ext]);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(originalName)}`);
    return res.sendFile(filePath(stored));
  }
  return res.download(filePath(stored), originalName);
}

module.exports = { UPLOAD_DIR, ALLOWED_EXT, MAX_FILE, receiveFile, removeFile, sendFile, safeOriginalName, isImage };
