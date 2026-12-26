// Sao lưu CSDL (Recovery): npm run backup
// Tạo bản sao nhất quán bằng VACUUM INTO, giữ lại 10 bản gần nhất trong data/backups/.
// Phục hồi: dừng server, chép file sao lưu đè lên data/studyconnect.db, rồi chạy lại npm start.
const fs = require('node:fs');
const path = require('node:path');
const { db, DATA_DIR } = require('../src/db');

const dir = path.join(DATA_DIR, 'backups');
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const file = path.join(dir, `studyconnect-${stamp}.db`);
db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
console.log(`Đã sao lưu: ${file}`);

const old = fs.readdirSync(dir).filter((f) => f.endsWith('.db')).sort().reverse().slice(10);
old.forEach((f) => fs.rmSync(path.join(dir, f)));
if (old.length) console.log(`Đã xóa ${old.length} bản sao lưu cũ.`);
console.log('Lưu ý: file tài liệu người dùng tải lên nằm ở data/uploads — hãy sao lưu kèm thư mục này.');
