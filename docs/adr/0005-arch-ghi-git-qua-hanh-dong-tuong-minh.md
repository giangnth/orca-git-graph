# ADR-0005: Plugin ghi git chỉ qua hành động tường minh của người dùng

## Status

Accepted

## Date

2026-12-09

## Context

Tới ADR-0004, plugin chỉ đọc git. Nguyên tắc này nằm ở năm chỗ: driver "Plugin chỉ đọc đối với git"
của ADR-0001, driver "Plugin vẫn chỉ đọc git" của ADR-0002, `AGENTS.md:9-10`, `README.md:128` và
chú thích đầu `src/git.ts:1-3`. Thứ duy nhất worker ghi xuống đĩa là file mồi `.orca-graph` và một
dòng trong `.git/info/exclude`.

Chủ dự án muốn hai thao tác như các git client desktop (Q1–Q22, 2026-12-09):

* Bấm chuột phải vào một file trong WIP row, chọn "Discard changes" để đưa file về HEAD.
* Bấm chuột phải vào một commit trong commit graph, chọn "Push up to here" để đẩy commit đó và các
  commit trước nó lên upstream của branch mà Graph tab thuộc về.

Cả hai đều ghi git, nên mâu thuẫn trực tiếp với hai driver trên. Các ràng buộc đã đo trong repo:

* API của Orca không có context menu hay hộp thoại xác nhận cho plugin. `.orca/types/orca-frame`
  và `.orca/types/orca-host` không có hàm `menu`, `contextMenu` hay `dialog`.
* `runGit` (`src/git.ts:32-40`) có timeout 15 giây và đặt `GIT_TERMINAL_PROMPT=0`. Một lần push qua
  VPN hoặc pre-push hook có thể chạy lâu hơn 15 giây.
* `StatusFile.code` (`src/protocol.ts:138-145`) giữ đủ mã `XY` của `git status --porcelain`, nhưng
  WIP row chỉ hiện một chữ, nên người dùng không thấy phần staged và unstaged tách nhau.
* Plugin chưa đọc upstream, ahead hay behind ở đâu cả.
* Nhịp làm mới là 10 giây (ADR-0003), nên danh sách file trên màn hình có thể cũ hơn trạng thái thật
  tới 10 giây.

## Decision Drivers

* Một thao tác ghi git chỉ chạy khi người dùng tự chọn nó trên đúng một đối tượng: một file của một
  worktree, hoặc một commit.
* Thao tác mất dữ liệu (discard) phải được xác nhận, và không được chạy trên trạng thái khác với
  trạng thái người dùng đã thấy.
* Không có thao tác ghi đè lịch sử trên remote: không force push.
* Plugin không bao giờ hỏi mật khẩu và không bỏ qua hook của git.
* Không thêm quyền mới vào manifest.
* Phạm vi ghi phải nhỏ nhất đủ cho hai thao tác trên, để các lần mở rộng sau phải có ADR riêng.

## Considered Alternatives

### Alternative 1: Giữ plugin chỉ đọc

Không làm hai thao tác này. Người dùng discard và push bằng terminal hoặc git client khác.

* Pro: giữ nguyên mọi driver cũ, không thêm rủi ro mất dữ liệu.
* Con: plugin không đáp ứng được yêu cầu của chủ dự án, và người dùng phải rời Graph tab cho hai
  thao tác hằng ngày.

### Alternative 2: Chạy lệnh git trong terminal của Orca

Context menu mở một terminal bằng `terminal.create` và gõ sẵn `git restore ...` hoặc `git push ...`.

* Pro: plugin không tự ghi git; người dùng thấy lệnh, thấy hook và có thể nhập mật khẩu.
* Con: plugin không biết lệnh thành công hay thất bại, nên không làm mới đúng lúc và không báo kết quả.
* Con: tài liệu Orca không nói `terminal.create` cần quyền gì ngoài ba quyền đang có.
* Con: discard vẫn chạy mà không có bước so lại trạng thái file.

### Alternative 3: Worker ghi git cho mọi thao tác kiểu git client

Mở rộng plugin thành git client đủ: stage, commit, checkout, reset, push, force push.

* Pro: một lần quyết định cho mọi thao tác về sau.
* Con: phạm vi rủi ro lớn hơn nhiều so với yêu cầu, và mỗi thao tác cần quy tắc an toàn riêng.

### Alternative 4: Worker ghi git chỉ cho hai thao tác tường minh, có chốt an toàn

Worker chạy `git` qua `execFile` cho đúng hai request mới, mỗi request mang đủ đối tượng nó tác động:

* `graph.discard`: worktree, đường dẫn tương đối và mã `XY` người dùng đã thấy. Worker đọc lại
  `git status` của file đó và từ chối nếu mã khác.
* `graph.push`: sha và branch của worktree mà Graph tab thuộc về. Worker kiểm lại điều kiện
  fast-forward trước khi chạy `git push <remote> <sha>:<remoteref>`.

Context menu và hộp xác nhận được vẽ trong DOM của frame.

* Pro: đáp ứng đúng hai thao tác, và mỗi lần ghi có đủ đối tượng để kiểm lại ở worker.
* Pro: plugin biết kết quả, nên làm mới ngay và báo qua `notifications.show`, một quyền đã có.
* Con: plugin hết là "chỉ đọc git"; phải sửa `AGENTS.md` và `README.md`.
* Con: worker có thêm code path ghi, và push cần timeout riêng dài hơn `runGit`.

## Decision

We choose Alternative 4: worker ghi git chỉ cho hai thao tác tường minh, có chốt an toàn.

Quy tắc cho mọi thao tác ghi git từ nay:

* Chỉ chạy khi người dùng tự chọn thao tác trên một đối tượng cụ thể, không bao giờ chạy tự động.
* Request mang đủ đối tượng, và worker kiểm lại đối tượng đó: worktree phải có trong
  `listWorktrees`, đường dẫn phải qua `isRelativePath`, sha phải qua `assertSha`.
* Thao tác mất dữ liệu hiện hộp xác nhận nêu đúng tên file và hậu quả; Cancel là nút mặc định.
* Không force, không `--no-verify`, không hỏi mật khẩu (`GIT_TERMINAL_PROMPT=0`).
* Một thao tác ghi git mới ngoài hai thao tác dưới đây cần ADR riêng.

Discard changes:

* Chỉ có trên file của WIP row, mỗi lần một file. Không có trên thư mục untracked (`dir/`) và file
  đang conflict (`UU`, `AA`, `DD`).
* Đưa file về HEAD, mất cả phần staged và unstaged. File `M` hoặc `D` được khôi phục bằng
  `git restore --source=HEAD --staged --worktree`. File mới đã stage (`A `) bị gỡ khỏi index và xoá
  khỏi đĩa. File untracked (`??`) bị xoá. File đổi tên (`R`) được khôi phục đường dẫn cũ và đường dẫn
  mới bị xoá.

Push up to here:

* Chỉ có trên hàng commit của commit graph, không có trên WIP row, Ref list hay chip ref.
* Đẩy lên upstream của branch đang checkout trong worktree mà Graph tab thuộc về, không phải branch
  của worktree khác.
* Chỉ bật khi branch đó chứa commit, có upstream là một branch remote, upstream chưa chứa commit, và
  lần đẩy là fast-forward. Trường hợp khác thì mục bị làm mờ kèm lý do.
* Không `git fetch` trước khi đẩy. Nếu remote đã đổi, git từ chối non-fast-forward và plugin hiện lỗi
  đó.
* Chạy bằng `execFile` trong worker với timeout riêng 120 giây, qua runner riêng của
  `src/git-write.ts`, không qua `runGit`.

### Selection Rationale

Alternative 4 là phạm vi ghi nhỏ nhất đáp ứng được yêu cầu. Mỗi request mang đủ đối tượng, nên worker
kiểm lại được trước khi ghi, kể cả khi danh sách trên màn hình đã cũ tới 10 giây. Plugin biết kết quả
của lệnh, nên làm mới đúng lúc và báo lỗi bằng quyền đã có.

### Rejection Rationale

* Alternative 1 bị loại vì: không đáp ứng yêu cầu của chủ dự án.
* Alternative 2 bị loại vì: plugin không biết kết quả lệnh, không kiểm lại được trạng thái file trước
  khi discard, và quyền cần cho `terminal.create` chưa được ghi trong tài liệu Orca.
* Alternative 3 bị loại vì: phạm vi rủi ro vượt xa yêu cầu; mỗi thao tác thêm sau này cần quy tắc an
  toàn riêng, nên phải quyết định từng cái.

## Consequences

### Positive Impact

* Người dùng discard một file và đẩy commit mà không rời Graph tab.
* Mỗi lần ghi đều được kiểm lại ở worker, nên một danh sách cũ trên màn hình không gây discard nhầm.
* Không thêm quyền: `notifications:show` và `workspace:write` đã có trong manifest.

### Negative Impact

* Plugin không còn chỉ đọc git. Driver "chỉ đọc git" của ADR-0001 và ADR-0002 hết hiệu lực, ở điểm
  này và chỉ ở điểm này. `AGENTS.md:9-10`, `README.md:62-65` và `README.md:128` phải sửa cùng thay
  đổi code. Lệnh ghi git nằm trong file riêng `src/git-write.ts`, nên `src/git.ts` vẫn chỉ đọc và chú
  thích đầu của nó vẫn đúng.
* Discard xoá file untracked và file mới đã stage khỏi đĩa, không có thùng rác. Hộp xác nhận là chốt
  chặn duy nhất.
* Push dùng upstream trong `refs/remotes` trên máy, có thể cũ. Điều kiện "chưa đẩy" có thể sai cho tới
  lần fetch sau; git vẫn từ chối lần đẩy không fast-forward.
* Worker có thêm hai code path ghi và một timeout riêng; test cần repo bare làm `origin`.
* Context menu và hộp xác nhận vẽ trong DOM, nên plugin tự lo đóng menu (Esc, bấm ra ngoài, cuộn,
  vẽ lại) và thứ tự ưu tiên với phím Esc của Diff pane.

### Follow-up Actions

* [ ] Nút `force push` riêng, cần ADR riêng.
* [ ] Chọn nhiều file hoặc "Discard all".
* [ ] Tạo upstream cho branch chưa có upstream.
* [ ] Phím tắt mở context menu (Shift+F10, phím Menu).

## Related ADRs

* ADR-0001: Graph tab mở trong tab editor qua file mồi `.orca-graph`. ADR này thay driver "Plugin chỉ
  đọc đối với git" của nó.
* ADR-0002: Màn diff đọc một unified patch do worker cắt theo chế độ. ADR này thay driver "Plugin vẫn
  chỉ đọc git" của nó.
* ADR-0003: Tự làm mới bằng nhịp 10 giây và dấu vân tay git. Nhịp này là lý do discard phải so lại mã
  `XY`.
