// Bộ lọc ngôn từ tục tĩu cho ô thảo luận nhóm.
// Nhận diện cả: có dấu / không dấu, viết tắt (teencode), chèn ký tự (đ.m, d-m-m), cách chữ (đ m),
// lặp chữ (đmmmm, fuuuck), thay số (đ1t, sh1t) và viết dính (địtmẹ).
// Danh sách mặc định được thiết kế để tránh bắt nhầm từ thường: "buổi học", "đeo kính", "các bạn", "lon nước", "du lịch"...
const { db } = require('./db');

// Từ có dấu: chỉ khớp đúng dạng có dấu (vì bỏ dấu sẽ trùng từ thường, VD "buồi"→"buoi" ~ "buổi")
const ACCENTED = ['địt', 'đụ', 'đéo', 'lồn', 'cặc', 'buồi', 'đĩ', 'đỹ', 'cứt', 'điếm'];
// Cụm từ có dấu (xúc phạm)
const ACCENTED_PHRASES = ['óc chó', 'đồ chó', 'mẹ mày', 'má mày', 'đồ ngu', 'thằng ngu', 'con ngu', 'ngu như chó', 'súc vật', 'chó chết', 'đồ khốn', 'thằng khốn'];
// Viết tắt/không dấu: khớp nguyên token (đã bỏ dấu, gộp chữ lặp)
// (không gồm 'vl' vì trùng viết tắt "Vật lý")
const PLAIN_TOKENS = ['dm', 'dcm', 'dkm', 'dmm', 'dcmm', 'dit', 'djt', 'vcl', 'vkl', 'vcc', 'clm', 'cmm', 'cmnr', 'loz', 'cak', 'dume', 'duma', 'dmvl'];
// Cụm không dấu (tránh cụm dễ trùng câu thường như "me may" ~ "mẹ mấy giờ")
const PLAIN_PHRASES = ['du ma', 'du me', 'dit me', 'dit ma', 'dit con me', 'deo biet', 'deo hieu'];
// Ngoại lệ hợp lệ, gỡ ra trước khi kiểm tra
const ALLOW_PHRASES = ['quả óc chó', 'hạt óc chó', 'sữa óc chó', 'bánh óc chó', 'cây óc chó'];
// Gốc từ tiếng Anh: khớp đầu token (fucking, fucker, shitty...)
const EN_STEMS = ['fuck', 'fuk', 'shit', 'bitch', 'cunt', 'asshole', 'motherfuck', 'dickhead', 'bastard', 'pussy', 'wtf', 'stfu'];

const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };
const strip = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
const collapse = (s) => s.replace(/(\p{L})\1+/gu, '$1'); // gộp chữ lặp: "đmmmm" → "đm", "fuuuck" → "fuck"

/** Tách token, nối các chữ cái đứng riêng lẻ ("đ . m", "d m m") thành một token */
function tokenize(text) {
  const t = text.normalize('NFC').toLowerCase().replace(/[0134578@$]/g, (c) => LEET[c] || c);
  const raw = t.split(/[^\p{L}]+/u).filter(Boolean);
  const out = [];
  let buf = '';
  for (const w of raw) {
    if ([...w].length === 1) { buf += w; continue; }
    if (buf) { out.push(buf); buf = ''; }
    out.push(w);
  }
  if (buf) out.push(buf);
  return out;
}

let customCache = null;
function customWords() {
  if (!customCache) customCache = db.prepare('SELECT word FROM banned_words').all().map((r) => r.word);
  return customCache;
}
function invalidateCustom() { customCache = null; }

/** Trả về danh sách từ vi phạm (rỗng nếu sạch) */
function findProfanity(text) {
  const tokens = tokenize(text);
  const found = new Set();
  const accTokens = tokens.map(collapse);                 // có dấu, gộp lặp
  const plainTokens = tokens.map((w) => collapse(strip(w))); // không dấu, gộp lặp
  const accLine = ` ${accTokens.join(' ')} `;
  const plainLine = ` ${plainTokens.join(' ')} `;
  const plainJoined = plainTokens.join('');

  for (const w of ACCENTED) {
    const cw = collapse(w);
    // Viết dính ("địtmẹ"): phần còn lại phải là một âm tiết có nguyên âm, để không bắt nhầm "đĩa", "đụng"
    const glued = (t) => { const i = t.indexOf(cw); if (i < 0 || t === cw) return false; const rest = t.slice(0, i) + t.slice(i + cw.length); return [...rest].length >= 2 && /[aeiouy]/.test(strip(rest)); };
    if (accTokens.some((t) => t === cw || glued(t))) found.add(w);
  }
  let safeLine = accLine;
  for (const a of ALLOW_PHRASES) safeLine = safeLine.split(` ${collapse(a)} `).join(' ');
  for (const p of ACCENTED_PHRASES) if (safeLine.includes(` ${collapse(p)} `)) found.add(p);
  for (const w of PLAIN_TOKENS) {
    const cw = collapse(w);
    if (cw.includes(' ') ? plainLine.includes(` ${cw} `) : plainTokens.includes(cw)) found.add(w);
  }
  // Viết dính các tổ hợp mạnh: "ditme", "dmvcl", "vclm"...
  for (const w of ['ditme', 'ditcon', 'dcm', 'dkm', 'vcl', 'vkl', 'dmm', 'duma', 'dume']) {
    if (plainTokens.some((t) => t.length > w.length && t.includes(w))) found.add(w);
  }
  for (const p of PLAIN_PHRASES) if (plainLine.includes(` ${collapse(p)} `)) found.add(p);
  for (const s of EN_STEMS) if (plainTokens.some((t) => t.startsWith(collapse(s)))) found.add(s);
  // Từ cấm do admin thêm: khớp cả có dấu và không dấu (theo token hoặc cụm)
  for (const w of customWords()) {
    const a = collapse(w), p = collapse(strip(w));
    if (accLine.includes(` ${a} `) || plainLine.includes(` ${p} `) || (p.length >= 4 && plainJoined.includes(p.replace(/ /g, '')))) found.add(w);
  }
  // Gộp các biến thể trùng nhau (VD "dm" và "dmm" sau khi gộp chữ lặp)
  const seen = new Set();
  return [...found].filter((w) => { const k = collapse(strip(w)); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Che từ để hiển thị cho người dùng: "địt" → "đ*t" */
const mask = (w) => (w.length <= 2 ? w[0] + '*' : w[0] + '*'.repeat(w.length - 2) + w[w.length - 1]);

// ---- Xử lý vi phạm: 3 lần trong 24 giờ => tạm khóa chat 30 phút ----
const STRIKES = 3;
const MUTE_MIN = 30;
function muteUntil(userId) {
  const rows = db.prepare("SELECT created_at FROM moderation_logs WHERE user_id=? AND created_at >= datetime('now','-1 day') ORDER BY id DESC").all(userId);
  if (rows.length < STRIKES) return null;
  const last = new Date(rows[0].created_at.replace(' ', 'T') + 'Z').getTime();
  const until = last + MUTE_MIN * 60000;
  return until > Date.now() ? new Date(until) : null;
}
function logViolation(userId, groupId, content, words, source = 'Thảo luận nhóm') {
  db.prepare('INSERT INTO moderation_logs (user_id,group_id,content,matched,source) VALUES (?,?,?,?,?)').run(userId, groupId, String(content).slice(0, 2000), words.join(', '), source);
  if (!userId) return 0;
  return db.prepare("SELECT COUNT(*) c FROM moderation_logs WHERE user_id=? AND created_at >= datetime('now','-1 day')").get(userId).c;
}

module.exports = { findProfanity, mask, muteUntil, logViolation, invalidateCustom, STRIKES, MUTE_MIN, strip, collapse };
