# StudyConnect

Ứng dụng web kết nối và thành lập nhóm học tập (theo bài tập ví dụ của Chương 7 – Kỹ thuật phần mềm).

## Chạy ứng dụng

**Yêu cầu:** [Node.js](https://nodejs.org) **22.13 trở lên** (tải bản LTS). Không cần cài cơ sở dữ liệu vì SQLite có sẵn trong Node.

```bash
# 1. Tải mã nguồn (hoặc bấm Code → Download ZIP trên GitHub rồi giải nén)
git clone https://github.com/<tên-tài-khoản>/<tên-repo>.git
cd <tên-repo>

# 2. Cài thư viện (chỉ cần làm một lần)
npm install

# 3. Chạy web, sau đó mở http://localhost:3000
npm start
```

**Chạy thử trên trình duyệt, không cần cài gì (GitHub Codespaces):** trên trang repo, bấm **Code → Codespaces → Create codespace on main**. Chờ khoảng 1–2 phút để môi trường tự cài thư viện và chạy server, web sẽ tự mở ở tab mới. Nếu không tự mở, vào tab **PORTS** ở khung dưới và bấm biểu tượng quả địa cầu ở dòng cổng `3000`. Dùng xong, vào github.com/codespaces để **Stop** hoặc xóa codespace, tránh tốn giờ miễn phí.

| Lệnh | Tác dụng |
|---|---|
| `npm start` | Chạy server (đổi cổng bằng biến `PORT`, ví dụ `PORT=8080 npm start`) |
| `npm test` | Chạy 60 kiểm thử tự động (unit test và kiểm thử tích hợp) |
| `npm run backup` | Sao lưu CSDL vào `data/backups/` (giữ 10 bản gần nhất) |

Lần chạy đầu tiên, ứng dụng tạo file `data/studyconnect.db` kèm dữ liệu mẫu. Muốn làm lại từ đầu thì xóa thư mục `data/`. Thư mục `data/` và `node_modules/` không được đưa lên GitHub (xem `.gitignore`).

| Vai trò | Email | Mật khẩu |
|---|---|---|
| Admin | admin@studyconnect.local | Admin@123 |
| Mentor | mentor@studyconnect.local / mentor2@studyconnect.local | Mentor@123 |
| Mentee | mentee@studyconnect.local / mentee2@… / mentee3@… | Mentee@123 |

> ⚠️ Đây là tài khoản **dữ liệu mẫu** để chạy thử trên máy. Nếu đưa web lên mạng thật, hãy xóa `data/` để tạo dữ liệu mới và đổi ngay mật khẩu các tài khoản này.

**Tích hợp liên tục (CI):** mỗi lần đẩy code lên nhánh `main`, GitHub Actions tự cài thư viện và chạy toàn bộ kiểm thử (`.github/workflows/ci.yml`). Xem kết quả ở tab **Actions** của repo.

## Triển khai lên Render (có link công khai)

GitHub chỉ lưu mã nguồn, GitHub Pages không chạy được server Node.js. Để có link công khai, tạo **Web Service** trên [Render](https://render.com) từ repo này với cấu hình:

| Mục | Giá trị |
|---|---|
| Runtime | Node |
| Build Command | `npm install` |
| Start Command | `npm start` |
| Health Check Path | `/api/health` |
| Biến môi trường | `NODE_VERSION=22`, `NODE_ENV=production`, `ADMIN_PASSWORD=<mật khẩu admin của bạn>` |

Giới hạn của gói **Free**: web ngủ sau 15 phút không có truy cập, lần mở kế tiếp mất khoảng 1 phút. Ổ đĩa không lưu lâu dài, nên mỗi lần web khởi động lại, ngủ hoặc triển khai lại, CSDL SQLite và file tải lên đều quay về dữ liệu mẫu. Muốn giữ dữ liệu cần gói trả phí có Persistent Disk, đặt `DATA_DIR` trỏ vào ổ đĩa đó.

## Kiến trúc (Monolith: Frontend – Backend – API – Database)

```
server.js               Khởi động Express, header bảo mật, xử lý lỗi tập trung
src/db.js               Lược đồ CSDL SQLite + dữ liệu mẫu + transaction
src/moderation.js       Bộ lọc ngôn từ tục tĩu (nhận diện biến thể né lọc)
src/contentGuard.js     Áp bộ lọc cho MỌI dữ liệu gửi lên + đếm vi phạm khi nhắn tin
src/connections.js      Quy tắc ai được nhắn tin riêng cho ai (kết nối, cùng nhóm, chặn)
src/routes/messages.js  Tin nhắn riêng 1-1 (kèm gửi file)
src/uploads.js          Tải file lên, dùng chung cho tài liệu nhóm và tin nhắn riêng
src/recommender.js      Gợi ý nhóm & chủ đề ôn tập (thay được bằng AI, có phương án dự phòng khi lỗi)
src/notifier.js         Thành phần gửi thông báo (tách riêng để dễ sửa và dùng lại)
src/rules.js            Quy tắc nghiệp vụ thuần, ví dụ kiểm tra sức chứa 2–12 (có unit test)
scripts/backup.js       Sao lưu CSDL
.github/workflows/      CI chạy kiểm thử tự động trên GitHub
.devcontainer/          Cấu hình GitHub Codespaces (Node 22, tự cài và chạy)
src/lib.js              Xác thực phiên, phân quyền, kiểm tra dữ liệu vào, giới hạn tần suất
src/routes/auth.js      Đăng ký, đăng nhập/đăng xuất, hồ sơ, thông báo
src/routes/groups.js    Đề nghị lập nhóm, xin vào nhóm (mentor duyệt), thảo luận, tài liệu, lịch học, gợi ý nhóm
src/routes/community.js Mentor, yêu cầu kết nối, hướng dẫn ôn tập, báo cáo vi phạm
src/routes/admin.js     Quản trị: người dùng & quyền mentor, duyệt nhóm, phân công mentor, môn học, báo cáo, nhật ký
public/                 Giao diện SPA (HTML/CSS/JS thuần)
test/unit.test.js       Unit test (sức chứa, gợi ý, thông báo, lọc ngôn từ)
test/api.test.js        Kiểm thử tích hợp qua API
```

## Quy trình chính (phiên bản 3)

1. **Đăng ký**: mọi tài khoản mới đều là **Mentee**. Chỉ **Admin** mới cấp quyền Mentor, tại trang *Người dùng & mentor*, và phải chọn môn mà mentor được hướng dẫn.
2. **Đề nghị lập nhóm** (chỉ mentee làm được): khai báo đủ thông tin môn học (mã môn, tên môn, số tín chỉ, học kỳ, năm học, giảng viên phụ trách, lớp học phần nếu có) và thông tin nhóm (tên, mục tiêu, sức chứa 2–12, thời gian học, lớp đang học của mình). Nếu mã môn đã có trong hệ thống thì tên môn và số tín chỉ phải khớp. Nhóm mới ở trạng thái **chờ duyệt** và chưa ai khác nhìn thấy.
3. **Admin duyệt nhóm**: kiểm tra thông tin rồi chọn **mentor phụ trách** (bắt buộc). Mentor này **nắm quyền trưởng nhóm**, còn người đề nghị trở thành thành viên thường. Nếu bị từ chối (admin phải ghi lý do), người đề nghị không sửa được nhóm mà chỉ hủy đề nghị rồi gửi đề nghị mới. Nếu môn chưa có trong hệ thống, môn sẽ được tạo khi admin duyệt.
4. **Xin vào nhóm**: mentee phải nhập **lớp đang học** (ví dụ 25CTT2). Mọi yêu cầu đều phải được **mentor của nhóm duyệt**. Nhóm chưa có mentor thì không nhận yêu cầu mới.
5. **Mentee không được sửa thông tin nhóm**, kể cả người đề nghị lập nhóm. Chỉ mentor trưởng nhóm hoặc admin sửa được tên nhóm, mục tiêu, sức chứa và thời gian học. Thông tin môn học bị khóa sau khi duyệt.

## Đối chiếu với yêu cầu trong bài giảng

| Yêu cầu (slide) | Đáp ứng trong StudyConnect |
|---|---|
| Tìm nhóm theo môn học, thời gian; hiển thị số thành viên và nút tham gia | Trang *Tìm nhóm học tập*: lọc theo môn, từ khóa, thời gian, nhóm còn chỗ |
| Tạo nhóm, tham gia hoặc rời nhóm | Đề nghị lập nhóm (admin duyệt), xin vào nhóm (mentor duyệt), rời nhóm |
| Chia sẻ tài liệu, thống nhất lịch học | Tab *Tài liệu*, *Lịch rảnh* (heatmap và gợi ý khung giờ chung) và *Lịch học* của nhóm, trang *Lịch học của tôi* |
| Kết nối với khóa trên | Mentor khóa trên (do admin cấp quyền), yêu cầu kết nối, hướng dẫn ôn tập |
| AI đề xuất nhóm **và chủ đề ôn tập** | *Gợi ý cho bạn* (nhóm) và tab *Chủ đề ôn tập* (gợi ý chủ đề chưa học, mentor bấm "Lên lịch") |
| Đúng đắn: không tham gia một nhóm hai lần | Khóa chính `(group_id, user_id)` và kiểm tra trong transaction |
| Bảo mật: người ngoài không đọc được thảo luận riêng | Kiểm tra thành viên ở mọi API nội dung nhóm |
| Chịu lỗi: AI lỗi vẫn tìm và tham gia nhóm được | `src/recommender.js` có phương án dự phòng, có unit test và kiểm thử tích hợp |
| Mở rộng chức năng: dễ bổ sung AI | Bộ gợi ý nhận một "scorer" có thể thay bằng mô hình AI |
| Bảo trì, tái sử dụng: thành phần gửi thông báo | `src/notifier.js` độc lập, lỗi thông báo không làm hỏng nghiệp vụ |
| Hiệu quả: phản hồi < 2 giây | Chỉ mục CSDL cho các truy vấn tìm nhóm, tin nhắn, thông báo |
| Đa thiết bị (máy tính, máy tính bảng, điện thoại) | Giao diện responsive |
| Kiểm thử: biên 1/2/12/13, rời nhóm, nhóm đầy, tranh chấp chỗ cuối, AI gợi ý & không lộ dữ liệu | Có trong `test/unit.test.js` và `test/api.test.js` |
| Triển khai & vận hành: sao lưu, phục hồi, giám sát | `npm run backup`, API `GET /api/health` |
| Git, repository, CI | `.gitignore`, GitHub Actions |
| Con người kiểm tra thao tác tác động lớn | Admin duyệt nhóm và cấp quyền mentor; xác nhận trước khi xóa, khóa tài khoản |

**Phục hồi từ bản sao lưu:** dừng server, chép file `data/backups/studyconnect-<thời-gian>.db` đè lên `data/studyconnect.db`, rồi chạy lại `npm start`.

## Lọc ngôn từ trên toàn bộ web

- **Mọi ô nhập** đều được kiểm tra ở server trước khi lưu: thảo luận nhóm, tin nhắn riêng, đăng ký (họ tên), hồ sơ, đề nghị lập nhóm, sửa nhóm, lời nhắn xin vào nhóm, kết nối mentor, hướng dẫn ôn tập, chủ đề, lịch học, tên tài liệu tải lên, báo cáo, ghi chú của admin. Bộ lọc chạy dạng middleware chung (`src/contentGuard.js`), nên ô nhập thêm sau này cũng tự được bảo vệ.
- Nội dung có ngôn từ tục tĩu hoặc xúc phạm **bị chặn và không được lưu**. Người gửi thấy thông báo kèm từ vi phạm đã được che (ví dụ `v*l`), và nội dung vẫn còn trong ô nhập để sửa.
- Bộ lọc nhận diện: chữ có dấu và không dấu, teencode viết tắt (dm, vcl, dcm…), chèn ký tự (`đ.m`, `d-m-m`), cách chữ (`đ m`), lặp chữ (`đmmmm`, `fuuuck`), thay số (`đ1t`, `sh1t`), viết dính (`địtmẹ`) và tiếng Anh (fuck, shit…).
- Bộ lọc tránh bắt nhầm các từ thường như "buổi học", "đeo kính", "các bạn", "lon nước", "đĩa", "đụng lịch", "môn VL", "mẹ mấy giờ về", "quả óc chó".
- **Vi phạm 3 lần trong 24 giờ (ở bất kỳ đâu) thì bị tạm khóa nhắn tin 30 phút**, cả thảo luận nhóm lẫn tin nhắn riêng. Các mentor của nhóm được thông báo.
- Trang **Kiểm duyệt ngôn từ** của admin có: ô kiểm tra thử một câu, danh sách từ cấm bổ sung riêng của trường (khớp cả có dấu và không dấu), nhật ký nội dung bị chặn (ghi rõ nơi phát hiện) kèm nút khóa tài khoản. Danh sách từ mặc định nằm trong `src/moderation.js`.

## Lịch rảnh & chốt giờ học chung

- Mỗi người (mentee, mentor) **tô lịch rảnh trong tuần** trên bảng Thứ 2 → Chủ nhật, 7h → 22h, mỗi ô 1 giờ. Nhấn giữ rồi kéo, hoặc vuốt trên điện thoại, để tô nhiều ô cùng lúc. Lịch dùng chung cho mọi nhóm, sửa ở tab *Lịch rảnh* của nhóm hoặc trong *Hồ sơ*.
- Tab **Lịch rảnh** của nhóm hiển thị **bảng màu (heatmap)**: ô càng đậm thì càng nhiều thành viên rảnh, **★** là có mentor rảnh. Bấm vào một ô để xem ai rảnh, ai bận. Bảng cũng liệt kê những người chưa điền lịch.
- **Khung giờ đề xuất:** hệ thống tìm 3 khung 2–3 giờ liền không trùng nhau, có nhiều sinh viên rảnh suốt cả khung nhất, ưu tiên khung có mentor rảnh (`suggestSlots` trong `src/recommender.js`, có unit test). Mentor bấm **Lên lịch buổi học** thì form lịch học được điền sẵn ngày giờ của lần gần nhất sắp tới.
- Chỉ thành viên nhóm xem được lịch rảnh của nhóm. Admin và người ngoài nhóm không xem được.

## Kết nối mentor và tin nhắn riêng

- **Kết nối hai chiều.** Mentee gửi yêu cầu cho mentor, **hoặc mentor chủ động mời** mentee đang ở trong nhóm mình hướng dẫn (trang *Mentee của tôi*). Mentor không mời được người lạ ngoài nhóm, để chống spam. Chỉ người nhận được chấp nhận hay từ chối, người gửi được hủy, và khi đã kết nối thì bên nào cũng có thể kết thúc kết nối.
- **Tin nhắn riêng 1-1** (trang *Tin nhắn*, có số tin chưa đọc). Chỉ nhắn được với người **đã kết nối mentor–mentee** hoặc **đang cùng nhóm học**. Chỉ hai người trong cuộc đọc được, admin không có API đọc tin nhắn riêng. Có đánh dấu *Đã xem*, thu hồi tin của mình, **chặn người dùng**, và **báo cáo** tin nhắn (chỉ người nhận báo cáo được).
- **Gửi file trong tin nhắn riêng** (nút 📎), cùng quy tắc với tài liệu nhóm: tối đa 10MB, chỉ các định dạng cho phép, tên file qua bộ lọc từ tục. Ảnh (png, jpg) hiện xem trước ngay trong khung chat, file khác hiện dạng thẻ có nút tải về. Chỉ người gửi và người nhận tải được file. Thu hồi tin nhắn thì file bị xóa khỏi server.
- Danh sách thành viên nhóm có nút **Nhắn tin** cạnh từng người.

## Chức năng theo vai trò

**Mentee**: tìm nhóm theo mã môn, tên môn, giảng viên hoặc thời gian; xem gợi ý nhóm; đề nghị lập nhóm (sau khi duyệt thì là thành viên thường); xin vào nhóm (kèm lớp đang học); thảo luận, chia sẻ tài liệu, xem lịch học; tìm mentor và gửi yêu cầu kết nối; đọc hướng dẫn ôn tập; báo cáo vi phạm.

**Mentor trưởng nhóm** (mentor được admin phân công khi duyệt nhóm): sửa thông tin sinh hoạt của nhóm, giải tán nhóm, chuyển quyền trưởng nhóm cho mentor khác trong nhóm, cùng toàn bộ quyền của mentor nhóm.

**Mentor của nhóm** (gồm trưởng nhóm và mentor phụ): **duyệt hoặc từ chối thành viên** (có trang *Duyệt thành viên* gom yêu cầu của mọi nhóm), mời thành viên rời nhóm, tạo và xóa lịch học, xóa tin nhắn hoặc tài liệu vi phạm. Ngoài nhóm, mentor còn trả lời yêu cầu kết nối và viết hướng dẫn ôn tập. Mentor không chiếm chỗ của sinh viên, và mỗi nhóm có tối đa 3 mentor.

Mentee trong nhóm chỉ thảo luận, chia sẻ tài liệu, xem lịch, rời nhóm và báo cáo vi phạm.

**Admin**: duyệt đề nghị lập nhóm và phân công, gỡ hoặc thêm mentor; cấp hoặc thu hồi quyền mentor và chỉnh môn hướng dẫn; khóa tài khoản, cấp mật khẩu tạm; quản lý môn học; ẩn hoặc xóa nhóm; xử lý báo cáo vi phạm; xem nhật ký quản trị.

## Lỗ hổng/thiếu sót đã phát hiện và cách xử lý

| # | Vấn đề | Cách xử lý |
|---|---|---|
| 1 | Người dùng tự chọn role admin/mentor khi đăng ký | Trường `role` bị bỏ qua, mọi tài khoản mới là mentee. Chỉ API quản trị mới đổi được role, và bắt buộc chọn môn hướng dẫn khi cấp quyền mentor |
| 2 | Chỉ ẩn nút ở giao diện, không chặn ở API | Mọi API đều kiểm tra quyền ở backend (`requireRole`, `requireMember`, `requireLeader`) |
| 3 | IDOR: đoán id để đọc tin nhắn hoặc tải tài liệu của nhóm khác | Kiểm tra thành viên trước khi trả về tin nhắn, tài liệu, lịch, danh sách thành viên, và cả trước khi nhận file upload |
| 4 | Một SV tham gia cùng nhóm hai lần | Khóa chính `(group_id, user_id)` và kiểm tra trong transaction |
| 5 | Hai SV cùng chiếm chỗ cuối | Kiểm tra sức chứa và ghi thành viên trong `BEGIN IMMEDIATE`. Khi duyệt yêu cầu cũng kiểm tra lại sức chứa |
| 6 | Sức chứa ngoài khoảng 2–12, hoặc giảm xuống dưới số thành viên hiện có | Kiểm tra ở API và có `CHECK` trong CSDL |
| 7 | Trưởng nhóm rời nhóm làm nhóm "mồ côi" | Phải chuyển quyền trước, hoặc giải tán nhóm nếu là người cuối cùng |
| 8 | Admin đọc tùy ý thảo luận riêng của nhóm | Admin chỉ xem siêu dữ liệu nhóm. Nội dung vi phạm được lưu bản sao trong báo cáo để xử lý |
| 9 | Tài khoản bị khóa vẫn dùng được phiên đang mở | Xóa mọi phiên ngay khi khóa, và kiểm tra trạng thái khóa ở mỗi request |
| 10 | Mật khẩu lưu dạng thô, dò mật khẩu | Dùng bcrypt, yêu cầu mật khẩu tối thiểu 8 ký tự có chữ và số, khóa đăng nhập 15 phút sau 5 lần sai, thông báo lỗi chung chung để không lộ email nào tồn tại |
| 11 | Đăng xuất chỉ xóa cookie | Phiên lưu ở server và bị xóa khi đăng xuất. Cookie `HttpOnly`, `SameSite=Lax`, hết hạn sau 8 giờ. Đổi mật khẩu thì đăng xuất các thiết bị khác |
| 12 | CSRF | Mọi request thay đổi dữ liệu phải có header `X-Requested-With`, kết hợp cookie SameSite |
| 13 | XSS qua tin nhắn hoặc tên nhóm | Escape toàn bộ dữ liệu khi hiển thị, có CSP chặn inline script |
| 14 | Upload file nguy hiểm, ghi đè file, path traversal | Danh sách định dạng cho phép, tối đa 10MB, tên file lưu ngẫu nhiên, luôn tải xuống dạng attachment |
| 15 | Admin tự khóa mình, hoặc hạ quyền admin cuối cùng | Chặn cả hai trường hợp |
| 16 | Lạm dụng báo cáo, hoặc báo cáo nội dung mình không được xem | Phải thấy được nội dung mới báo cáo được. Không báo cáo chính mình, không gửi trùng, tối đa 10 báo cáo mỗi giờ |
| 17 | Spam yêu cầu kết nối mentor, hoặc mời mentor vào nhóm của người khác | Tối đa 5 yêu cầu đang chờ, chỉ mời được vào nhóm mình đang tham gia, chỉ mentor được gửi đến mới phản hồi được |
| 18 | Lịch học sai (kết thúc trước khi bắt đầu, trong quá khứ, trùng giờ) | Kiểm tra cả ba trường hợp, và chỉ trưởng nhóm hoặc mentor mới tạo được lịch |
| 19 | Bộ gợi ý lỗi làm hỏng cả trang, hoặc lộ thông tin riêng | Có cơ chế fallback (Fault Tolerance). Bộ gợi ý chỉ trả về thông tin công khai của nhóm |
| 20 | Thiếu chức năng quên mật khẩu | Admin cấp mật khẩu tạm, người dùng bắt buộc đổi ở lần đăng nhập kế tiếp |
| 21 | Thao tác quản trị không truy vết được | Có nhật ký quản trị (audit log) |
| 22 | SQL injection | Mọi truy vấn đều dùng tham số |
| 23 | Xóa môn học đang được dùng | Không cho xóa, chỉ cho chuyển sang trạng thái "ngừng hoạt động" |
| 24 | Nhóm chưa duyệt vẫn bị người khác nhìn thấy hoặc xin vào | Nhóm chờ duyệt hoặc bị từ chối chỉ người tạo và admin thấy. Thảo luận, tài liệu, lịch học chỉ mở khi nhóm đã được duyệt |
| 25 | Khai báo sai môn học (mã môn và tên môn không khớp) | Đối chiếu với danh mục môn học. Môn mới phải được admin xác nhận khi duyệt nhóm |
| 26 | Trưởng nhóm, mentor nhóm khác hoặc admin tự duyệt người vào nhóm | Chỉ mentor của chính nhóm đó duyệt được (`requireGroupMentor`) |
| 27 | Nhóm mất người duyệt | Mentor duy nhất không tự rời nhóm được. Admin thấy cảnh báo "Nhóm chưa có mentor" để phân công người thay thế. Nhóm chưa có mentor thì không nhận yêu cầu mới |
| 28 | Mentor tự chen vào nhóm | Mentor chỉ vào nhóm khi admin phân công hoặc khi nhận lời mời của mentee trong nhóm |
| 29 | Cấp quyền mentor cho mentee đang trong nhóm | Người đó chuyển thành mentor của nhóm (không còn chiếm chỗ sinh viên). Khi thu hồi quyền mentor, các thành viên của nhóm liên quan được thông báo |
| 31 | Mentee (người đề nghị) giữ quyền trưởng nhóm, tự sửa thông tin nhóm | Quyền trưởng nhóm thuộc về mentor phụ trách. API sửa nhóm từ chối mọi tài khoản mentee. Quyền trưởng nhóm chỉ chuyển được giữa các mentor |
| 32 | Nhóm mất trưởng nhóm khi mentor bị gỡ hoặc bị thu hồi quyền | Quyền tự chuyển cho mentor phụ lâu nhất. Nếu không còn mentor, nhóm ở trạng thái "chưa có trưởng nhóm", và mentor được admin phân công tiếp theo sẽ làm trưởng nhóm |
| 33 | Tin nhắn tục tĩu, xúc phạm trong thảo luận | Bộ lọc ở server chặn trước khi lưu, nhận diện cả biến thể né lọc. Vi phạm 3 lần/24 giờ bị tạm khóa chat 30 phút. Admin có nhật ký và quản lý được từ cấm bổ sung |
| 34 | Ngôn từ tục tĩu ở các ô ngoài thảo luận (tên nhóm, kết nối mentor, hồ sơ…) | Middleware lọc mọi dữ liệu gửi lên, kể cả tên tài liệu. Nhật ký ghi nguồn vi phạm, kể cả khách chưa đăng nhập |
| 35 | Kết nối một chiều (mentor không chủ động hỗ trợ được) | Mentor mời mentee trong nhóm mình hướng dẫn. Chặn mời người lạ, giới hạn 10 lời mời đang chờ, không trùng lời mời hai chiều |
| 36 | Tin nhắn riêng bị lạm dụng (người lạ nhắn, quấy rối, đọc trộm) | Chỉ nhắn khi đã kết nối hoặc cùng nhóm. Có chặn người dùng, báo cáo, lọc từ tục, giới hạn tần suất. Người ngoài cuộc và admin đều không đọc được |
| 37 | Thông báo bị spam khi nhắn liên tục | Chỉ gửi 1 thông báo cho đến khi người nhận đọc tin |
| 38 | Khó thống nhất lịch học chung | Bảng lịch rảnh theo tuần, heatmap của nhóm, gợi ý khung giờ tốt nhất, tạo buổi học từ khung đề xuất. Lịch rảnh chỉ thành viên nhóm xem được |
| 39 | File gửi trong tin nhắn riêng bị người ngoài tải (đoán id) hoặc bị dùng để đẩy file độc | Kiểm tra quyền nhắn tin trước khi nhận file. Chỉ người gửi hoặc người nhận tải được. Chặn định dạng, giới hạn 10MB. Ảnh xem trước có Content-Type cố định và `nosniff` |
| 40 | Tên file tiếng Việt bị lỗi font khi tải lên | Giải mã lại tên file theo UTF-8 (áp dụng cả cho tài liệu nhóm) |
| 30 | Spam đề nghị lập nhóm | Tối đa 3 nhóm chờ duyệt cùng lúc cho mỗi người, và không được trùng môn với nhóm mình đang có |

## Hướng mở rộng

- Thay bộ gợi ý dựa trên luật bằng mô hình AI. API `/api/groups/recommended` giữ nguyên, nên cơ chế fallback vẫn hoạt động.
- Gửi email đặt lại mật khẩu, đăng nhập SSO của trường (bảo trì thích nghi).
- Dùng WebSocket cho thảo luận thời gian thực (hiện tại giao diện tự tải lại tin nhắn mỗi 4 giây).
- Khi triển khai thật: đặt `NODE_ENV=production` và chạy sau HTTPS để cookie có cờ `Secure`, đồng thời sao lưu thư mục `data/` định kỳ.
