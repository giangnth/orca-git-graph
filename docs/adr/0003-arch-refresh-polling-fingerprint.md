# ADR-0003: Tự làm mới bằng nhịp 10 giây và dấu vân tay git thay cho watcher file

## Status

Accepted

## Date

2026-12-09

## Context

Graph tab phải hiện commit mới, checkout, fetch, stash, worktree thêm/xoá và cả file chưa stage khi
người dùng để tab mở. Orca không phát event nào khi một repository git đổi. Q13 chọn cách theo dõi
các file git (`HEAD`, `refs/`, `packed-refs`) và đợi yên 2 giây. Reviewer chỉ ra hai lỗi: watcher bỏ
sót checkout trong worktree phụ vì `HEAD` của nó nằm ở `<common>/worktrees/<name>/HEAD`, và watcher
mất khi worker nghỉ rồi khởi động lại. Q24 sau đó chọn chạy lại `git status` mỗi 10 giây khi tab mở;
Q34 mở lại Q13 và bỏ watcher, gộp việc phát hiện thay đổi vào chính nhịp 10 giây đó.

Các ràng buộc đã đo hoặc đọc trong repo:

* `git status` cho 17 worktree mất 0,58 giây một lượt (Q24); mỗi lần chạy có timeout 15 giây.
* Mỗi câu trả lời của `orca.panels.handle` tối đa 1 MiB; `README.md:38-45` liệt kê ba quyền đã có,
  không có quyền lưu trữ.
* Graph đọc tối đa 3.000 commit, 300 commit một trang (`src/git.ts:100-101`). Một lần tải đầy đủ đi
  qua mọi trang đó.
* Editor frame sở hữu bộ đếm giờ, nên tab đóng thì nhịp dừng theo; tab ẩn có dừng hay không phụ
  thuộc frame có báo `document.visibilityState === 'hidden'` hay không.
* Một file chưa stage chỉ đổi `git status`, không đổi `HEAD` hay ref nào.

## Decision Drivers

* Chỉ một cơ chế phát hiện thay đổi, không thêm vòng đời watcher phải gắn lại sau mỗi lần worker khởi
  động.
* Không bỏ sót thay đổi mà tab có hiện: commit, checkout ở worktree phụ, fetch, stash, khoá worktree.
* Sửa một file chưa stage không được kéo theo việc đọc lại tới 3.000 commit.
* Chi phí mỗi lượt có chặn trên rõ ràng và chỉ chạy khi tab đang mở.
* Không thêm quyền, không thêm request mới cho cùng dữ liệu.

## Considered Alternatives

### Alternative 1: Giữ watcher file git, thêm HEAD của worktree phụ

Theo dõi thêm `<common>/worktrees/*/HEAD` và gắn lại watcher ở mỗi request từ tab; vẫn đợi yên 2
giây rồi tải lại.

* Pro: độ trễ thấp nhất, khoảng 2 giây sau khi git ghi file.
* Con: vẫn là một thành phần có vòng đời riêng; worker khởi động lại là mất, phải nhớ gắn lại; và
  watcher chỉ thấy thứ git ghi ra file, không thấy trạng thái file làm việc.

### Alternative 2: Nhịp 10 giây tải lại toàn bộ mỗi lượt

Mỗi 10 giây gọi lại toàn bộ `loadSnapshot`: worktrees, refs, status và mọi trang commit.

* Pro: không cần so sánh gì, code ít nhất.
* Con: một lần lưu file cũng đọc lại tới 3.000 commit và toàn bộ ref; mỗi 10 giây một lần kể cả khi
  không có gì đổi, trong khi `git status` đã mất 0,58 giây.

### Alternative 3: Theo dõi đệ quy mọi file trong mọi worktree

`fs.watch` trên từng worktree, bắt mọi lần ghi file.

* Pro: thấy cả file chưa stage ngay khi ghi, không cần chờ nhịp.
* Con: file build, log, `venv` cũng làm nó chạy liên tục; số watcher tỉ lệ với số worktree; vẫn có
  vòng đời phải gắn lại.

### Alternative 4: Nhịp 10 giây, một dấu vân tay git quyết định có tải lại hay không

Mỗi 10 giây gọi đúng một request `graph.status`. Worker trả hai thứ trong cùng câu trả lời: statuses
của từng worktree và một sha256 của `for-each-ref` (heads, remotes, tags, stash), toàn bộ stash
reflog, và mọi trường đã parse của `git worktree list --porcelain` (HEAD, branch, isMain, isBare,
detached, locked, lockedReason, prunable, prunableReason). Tab so dấu vân tay: khác thì tải lại
graph; chỉ statuses khác thì cập nhật WIP row và không đọc lại commit. Kết quả của một lượt bị bỏ nếu
`loadToken` đã đổi, và lượt không chạy khi tab ẩn, đang tải, hoặc lượt trước chưa xong.

* Pro: một cơ chế, một request; commit, checkout ở worktree phụ, fetch, stash (kể cả drop entry không
  phải tip), lock và thêm/xoá worktree đều đổi dấu vân tay.
* Pro: sửa file chưa stage chỉ đổi statuses, nên không đọc lại commit; tab đóng là bộ đếm giờ chết
  theo.
* Con: độ trễ tới 10 giây, lâu hơn khi một lượt đang chạy hoặc `git status` chạm timeout 15 giây.
* Con: vẫn chạy `git status` mỗi 10 giây (0,58 giây cho 17 worktree); một lỗi git ở bước vân tay làm
  cả câu trả lời lỗi, và lượt đó im lặng.

## Decision

We choose Alternative 4: nhịp 10 giây, một dấu vân tay git quyết định có tải lại hay không.

### Selection Rationale

Nhịp 10 giây vốn đã phải chạy `git status` để WIP row đúng (Q24). Thêm một phép đọc ref và một
sha256 vào cùng request rẻ hơn nhiều so với việc tải lại toàn bộ graph, và nó phủ đúng những thay đổi
mà watcher bỏ sót. Bỏ watcher xoá một thành phần có vòng đời riêng, đúng lỗi reviewer tìm ra. Dấu vân
tay tách hai loại thay đổi: đổi graph thì tải lại, chỉ đổi file làm việc thì cập nhật WIP row.

### Rejection Rationale

* Alternative 1 bị loại vì: vẫn phải giữ và gắn lại watcher sau mỗi lần worker khởi động, và watcher
  không thấy trạng thái file làm việc.
* Alternative 2 bị loại vì: một lần lưu file kéo theo việc đọc lại tới 3.000 commit.
* Alternative 3 bị loại vì: file build và log làm nó chạy liên tục, và vẫn có vòng đời watcher.

## Consequences

### Positive Impact

* Một cơ chế duy nhất; không còn watcher phải gắn lại khi worker khởi động lại.
* Commit, checkout ở worktree phụ, fetch, stash, lock và thêm/xoá worktree hiện trong thường ≤10 giây.
* Sửa file chưa stage cập nhật WIP row mà không đọc lại commit hay ref.
* Không thêm quyền; dấu vân tay chỉ sống trong bộ nhớ của tab.
* Một lượt đang tải hoặc một câu trả lời đến sau lần Refresh khác bị bỏ, nên không có dữ liệu cũ đè
  lên dữ liệu mới.

### Negative Impact

* Độ trễ tới 10 giây; lâu hơn khi một lượt đang chạy hoặc `git status` chạm timeout 15 giây.
* Mỗi tab đang mở chạy `git status` cho mọi worktree mỗi 10 giây; 0,58 giây cho 17 worktree là chi phí
  phải chấp nhận.
* Một lỗi ở `for-each-ref` hay `stash list` làm cả `graph.status` lỗi; lượt đó im lặng và nút Refresh
  mới báo lỗi.
* Dấu vân tay không phủ badge workspace/agent của Orca; chúng chỉ đổi ở lần tải đầy đủ hoặc Refresh
  tay.
* Tab ẩn chỉ dừng nhịp nếu editor frame báo `document.visibilityState === 'hidden'`; chưa kiểm được
  trong Orca thật.
* Lượt chỉ đổi WIP xoá cache diff của mọi worktree, nên diff WIP đang mở được tải lại mỗi lượt.
* Repo bare bỏ qua `git stash list` (lệnh này lỗi ngoài work tree); nhánh đó không có stash để theo
  dõi.

### Follow-up Actions

* [ ] Kiểm trong Orca thật: tab ẩn có làm frame báo `hidden` không, và đóng tab có dừng bộ đếm không.
* [ ] Làm mới badge workspace/agent theo nhịp nếu cần (dấu vân tay hiện không phủ).
* [ ] Cho chu kỳ cấu hình được nếu cần quyền `storage:own`.
* [ ] Cache diff theo worktree để lượt chỉ đổi WIP không phải tải lại diff đang mở.

## Related ADRs

* ADR-0001: Graph tab mở trong tab editor qua file mồi `.orca-graph`.
* ADR-0002: Màn diff đọc một unified patch do worker cắt theo chế độ.
