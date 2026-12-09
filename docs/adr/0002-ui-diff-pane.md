# ADR-0002: Màn diff đọc một unified patch do worker cắt theo chế độ

## Status

Accepted

## Date

2026-12-08

## Context

Graph tab có khung Commit detail hẹp 360 px, chỉ đủ hiện diff thô một cột, không số dòng, không tô
phần chữ đổi. Chủ dự án chốt thêm màn chi tiết file kiểu GitKraken (Q35–Q42): bấm một file thì màn
diff chiếm vùng Ref list + Graph, có Split và Inline, số dòng hai bên, tô dòng thêm/xoá và tô chữ
đổi trong cặp dòng; xem cả file, tự thu về đoạn đổi khi quá lớn; file chưa commit cũng mở được.

Các ràng buộc đã đo trong repo và tài liệu Orca:

* Mỗi câu trả lời của `orca.panels.handle` tối đa 1 MiB (`ANSWER_MAX_BYTES` đang giữ 900 KiB).
* Frame của plugin không có mạng và không có thư viện diff; plugin chỉ đọc git.
* `editor.open` chỉ mở cho worker (`.orca/types/orca-host/index.d.ts:207`), nên nút "Mở trong Orca"
  phải đi qua một request mới.
* File untracked không có trong `git diff HEAD`; `git diff --no-index` thoát mã 1, treo ở FIFO, lỗi ở
  symlink trỏ thư mục và đưa đường dẫn tuyệt đối vào header.
* Split view và tô chữ đổi cần số dòng cũ/mới và cặp dòng xoá/thêm. Unified patch có đủ hai thứ đó
  qua header `@@`.

## Decision Drivers

* Một payload duy nhất phải vừa 1 MiB và đủ cho cả Split lẫn Inline.
* Không thêm thư viện diff vào frame.
* Untracked, symlink, FIFO và repo chưa có commit phải xử lý mà không treo và không lộ đường dẫn máy.
* Plugin vẫn chỉ đọc git; không thêm quyền, không thêm `storage:own`.
* File lớn không được làm request bị từ chối và không được hiện nửa file mà không báo.

## Considered Alternatives

### Alternative 1: Worker trả hai phiên bản file, editor tự diff

Worker đọc blob cũ và mới (hoặc file trên đĩa) rồi trả cả hai; editor dựng hàng Split/Inline.

* Pro: editor kiểm soát hoàn toàn cách ghép cặp và tô chữ.
* Con: phải viết thuật toán diff trong frame; payload gấp đôi; file 5.000 dòng vượt 1 MiB nhanh
  hơn nhiều so với một patch.

### Alternative 2: Giữ patch thô cũ, chỉ làm giao diện đẹp hơn

Giữ `graph.diff` trả patch bị cắt ở 2.000 dòng / 256 KiB; màn diff chỉ vẽ lại chuỗi đó.

* Pro: ít thay đổi worker nhất.
* Con: không có "xem cả file" (Q37), và patch bị cắt giữa hunk thì Split không dựng được hàng đúng.

### Alternative 3: Một patch, untracked đi qua `git diff --no-index`

Dùng `git diff` cho file tracked và `git diff --no-index` cho untracked, ghép thành một patch.

* Pro: nội dung file do git sinh, không phải tự dựng.
* Con: `--no-index` thoát mã 1 nên mọi lần đọc untracked đều là lỗi; FIFO làm treo tới timeout;
  symlink trỏ thư mục lỗi; header chứa đường dẫn tuyệt đối.

### Alternative 4: Một unified patch, worker chọn context và tự dựng patch cho file mới

Worker đo hai bên bằng `git cat-file -s` và số dòng, chọn `--unified` lớn cho "Toàn bộ file" hoặc 3
cho "Chỉ thay đổi", tự thu về hunk ±3 khi một bên vượt 5.000 dòng / 256 KiB, và tự dựng patch cho
file untracked/mới từ nội dung đã đọc (NUL → binary, symlink → đường dẫn đích, FIFO không đọc).
Editor parse patch thành hunk, hàng Split/Inline và khoảng ký tự đổi.

* Pro: một payload, một parser, số dòng lấy trực tiếp từ header `@@`.
* Pro: untracked không đi qua `--no-index`, nên không thoát mã 1, không treo FIFO, không lộ đường
  dẫn tuyệt đối; header của pane lấy từ hàng file đang chọn.
* Con: worker có thêm nhánh tự dựng patch và bước đo hai bên; `truncated` vẫn phải giữ làm chốt
  chặn cuối cho dòng dài nhiều ký tự điều khiển.

## Decision

We choose Alternative 4: một unified patch, worker chọn context và tự dựng patch cho file mới.

### Selection Rationale

Unified patch cho đúng thứ màn diff cần: số dòng hai bên từ `@@`, thứ tự dòng để ghép cặp, và nội
dung để tô chữ đổi. Một payload giữ dưới 1 MiB dễ hơn hai phiên bản file, và parser thuần trong
frame không cần thư viện. Nhánh tự dựng patch cho untracked loại bỏ đúng bốn lỗi của `--no-index`.

### Rejection Rationale

* Alternative 1 bị loại vì: cần thuật toán diff trong frame và payload gấp đôi.
* Alternative 2 bị loại vì: không đáp ứng "xem cả file" và Split trên patch bị cắt.
* Alternative 3 bị loại vì: `--no-index` thoát mã 1, treo ở FIFO, lỗi ở symlink trỏ thư mục và lộ
  đường dẫn tuyệt đối.

## Consequences

### Positive Impact

* Một parser (`editor/patch.ts`) phục vụ cả Split, Inline, số dòng và tô chữ đổi.
* File untracked, file chỉ còn trong index và repo chưa có commit đều mở được mà không treo.
* Không thêm quyền: `workspace:write` đã có cho `editor.open`; lựa chọn xem chỉ nằm trong tab.

### Negative Impact

* Worker phải đo hai bên trước khi chạy diff, tốn thêm vài lệnh git cho mỗi lần bấm file.
* Patch tự dựng là một code path riêng phải giữ khớp với định dạng git.
* Khi patch vượt 1 MiB sau khi escape JSON, `truncated` vẫn cắt giữa hunk; pane phải báo rõ.
* Dòng meta của patch không được vẽ, nên đổi tên và chế độ file không hiện trong thân diff; header
  lấy từ hàng file.

### Follow-up Actions

* [ ] Lưu lựa chọn Split/Inline và Toàn bộ file/Chỉ thay đổi qua lần mở tab sau, nếu cần quyền
  `storage:own`.
* [ ] Mở file WIP trong chính worktree của nó thay vì worktree chủ tab.
* [ ] Blame, History và tô màu cú pháp (Q38, Q39 để sau).

## Related ADRs

* ADR-0001: Graph tab mở trong tab editor qua file mồi `.orca-graph`.
