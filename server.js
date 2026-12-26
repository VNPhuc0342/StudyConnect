// StudyConnect — điểm khởi động server
const [maj, min] = process.versions.node.split('.').map(Number);
if (maj < 22 || (maj === 22 && min < 13)) {
  console.error(`StudyConnect cần Node.js >= 22.13 (đang dùng ${process.versions.node}). Tải tại https://nodejs.org`);
  process.exit(1);
}

const express = require('express');
const path = require('node:path');
const { seed, db } = require('./src/db');
const L = require('./src/lib');

function createApp() {
  seed();
  const app = express();
  app.disable('x-powered-by');
  // Chạy sau máy chủ trung gian (Render, Railway...) thì tin 1 lớp proxy để lấy đúng IP người dùng
  app.set('trust proxy', process.env.RENDER || process.env.TRUST_PROXY ? 1 : false);

  // Header bảo mật: chống XSS (CSP), clickjacking, MIME sniffing
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  app.use(express.json({ limit: '100kb' }));
  // Kiểm tra sức khỏe hệ thống (Availability): dùng cho giám sát / nền tảng triển khai
  const startedAt = Date.now();
  app.get('/api/health', (_req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({ status: 'ok', db: 'ok', uptime_s: Math.round((Date.now() - startedAt) / 1000) });
    } catch (e) {
      res.status(503).json({ status: 'error', db: 'unavailable' });
    }
  });
  // Cấu hình công khai cho giao diện: chỉ hiện nút điền sẵn tài khoản Admin khi đang dùng mật khẩu mẫu
  app.get('/api/public/config', (_req, res) => res.json({ demo_admin: !process.env.ADMIN_PASSWORD }));
  app.use(L.parseCookies);
  app.use('/api', L.csrfGuard, L.loadUser);
  // Mật khẩu tạm do admin cấp: bắt buộc đổi trước khi dùng chức năng khác
  app.use('/api', (req, _res, next) => {
    if (req.user?.must_change_password && !req.path.startsWith('/auth/'))
      return next(new L.HttpError(403, 'Bạn cần đổi mật khẩu tạm trước khi tiếp tục.'));
    next();
  });
  // Chặn ngôn từ tục tĩu trên mọi dữ liệu gửi lên (src/contentGuard.js)
  app.use('/api', require('./src/contentGuard').guardBody);
  app.use('/api', require('./src/routes/auth'));
  app.use('/api/admin', require('./src/routes/admin'));
  app.use('/api', require('./src/routes/groups'));
  app.use('/api', require('./src/routes/community'));
  app.use('/api', require('./src/routes/messages'));
  app.use('/api', (_req, _res, next) => next(L.notFound('API không tồn tại.')));

  app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html' }));

  // Xử lý lỗi tập trung — không lộ stack trace cho người dùng
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Dữ liệu gửi lên không đúng định dạng JSON.' });
    if (err.code === 'ERR_SQLITE_ERROR' && /UNIQUE|PRIMARY KEY/.test(err.message)) return res.status(409).json({ error: 'Dữ liệu bị trùng.' });
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Lỗi máy chủ, vui lòng thử lại.' : err.message });
  });
  return app;
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3000;
  createApp().listen(PORT, () => {
    console.log(`StudyConnect đang chạy tại http://localhost:${PORT}`);
    console.log(`Tài khoản mẫu: ${process.env.ADMIN_PASSWORD ? 'admin (mật khẩu theo ADMIN_PASSWORD)' : 'admin@studyconnect.local / Admin@123'} · mentor@studyconnect.local / Mentor@123 · mentee@studyconnect.local / Mentee@123`);
  });
}

module.exports = { createApp };
