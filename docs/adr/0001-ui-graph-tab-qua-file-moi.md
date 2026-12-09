# ADR-0001: Graph tab mở trong tab editor qua file mồi `.orca-graph`

## Status

Accepted

## Date

2026-12-08

## Context

Plugin `worktree-graph` hiện commit graph của một repo, đánh dấu từng worktree trên graph, theo bố
cục ba cột kiểu GitKraken: Ref list bên trái, graph ở giữa, chi tiết commit bên phải. Chủ dự án chọn
bố cục này (biến thể A) sau khi xem prototype trên dữ liệu thật của một repository có nhiều
worktree.

Orca 1.4.294 chỉ cho plugin hai chỗ để hiện giao diện. Nguồn là tài liệu đi kèm Orca, lấy bằng
`orca skills get orca-plugin-authoring --reference references/manifest.md`:

* Panel ở sidebar phải. `PanelContribution.icon`: "Icon shown in the right-sidebar activity bar".
* Custom editor trong tab editor. `CustomEditorContribution`: "An editor for the listed files, shown
  in the editor tab beside Source. It must list at least one extension or file name."

Custom editor có ba ràng buộc:

* Tab chỉ mở được file nằm trong worktree. Gói app (`app.asar`, chunk `node-cli-startup-*.js`) từ
  chối đường dẫn khác với lỗi "path must be relative and inside the workspace".
* Editor không biết nó mở file nào. `EditorDocument` chỉ có `version`, `readOnly`, `content`,
  `fileType` và `ancestor` (`.orca/types/orca-frame/index.d.ts`, sinh bằng `orca plugin types`).
* Orca giữ tab riêng cho từng worktree. Tab không đi theo người dùng khi họ chuyển workspace.

Một spike ngày 2026-12-08 đã kiểm ba giả định trên một worktree của repository đó:

| Giả định | Kết quả |
|---|---|
| Worker của plugin chạy được `git` qua `child_process` | Đúng. Worker trả `git version 2.53.0`. |
| `editor.open` mở một `.orca-graph` chưa tồn tại thì custom editor vẫn hiện | Sai. Tab báo `ENOENT: no such file or directory, open '…/.orca-graph'`. |
| Trong editor, `workspace.readContext` trả về worktree chủ của tab | Đúng. Editor nhận đúng id của worktree đó. |

Khi file `.orca-graph` có mặt mà chưa được exclude, `git status` của worktree hiện
`?? .orca-graph`. File `.git/info/exclude` dùng chung cho mọi worktree của một repo: chạy
`git rev-parse --git-path info/exclude` trong một worktree phụ trả về đường dẫn
`.git/info/exclude` của repo chính.

## Decision Drivers

* Bố cục ba cột cần chiều rộng của vùng editor. Sidebar phải hẹp.
* Graph phải mở được bằng lệnh hoặc phím tắt, không bắt người dùng tạo file bằng tay.
* File mồi không được hiện trong `git status`, vì agent của Orca hay chạy `git add -A` và có thể
  commit nhầm nó. Nó cũng không được làm WIP row của worktree lúc nào cũng có sẵn một file.
* Plugin chỉ đọc đối với git. Mọi thứ plugin ghi xuống đĩa phải ít nhất có thể.
* Plugin hướng tới catalog, nên người dùng khác cũng phải chạy được mà không cần cấu hình thêm.

## Considered Alternatives

### Alternative 1: Custom editor, file mồi `.orca-graph` và một dòng trong `.git/info/exclude`

Lệnh "Worktree Graph: Open" chạy worker. Worker tạo file `.orca-graph` rỗng ở thư mục gốc của
worktree đang focus, nếu file chưa có. Lần đầu mở trong một repo, worker thêm dòng `.orca-graph` vào
`.git/info/exclude`, trừ khi `git check-ignore` cho thấy file đã bị bỏ qua sẵn. Sau đó worker gọi
`editor.open({ workspaceId, path: '.orca-graph' })`. Editor hỏi worker qua `plugin.request`, và
worker suy ra repo từ `workspace.readContext` cộng `workspace.list`.

* Pro: Có đủ chiều rộng cho ba cột, vì tab nằm trong vùng editor.
* Pro: File mồi không hiện trong `git status` của worktree nào, vì `info/exclude` dùng chung cho cả repo.
* Pro: Editor biết worktree chủ của tab, đã kiểm ở spike.
* Con: Plugin ghi xuống đĩa hai thứ: file 0 byte ở mỗi worktree đã mở graph, và một dòng trong
  `info/exclude` của mỗi repo.
* Con: Plugin cần quyền `workspace:write` để gọi `editor.open`. Quyền này đẩy `engines.orca` lên
  tối thiểu `>=1.4.248`.

### Alternative 2: Panel `html` ở sidebar phải

* Pro: Không ghi file nào xuống đĩa.
* Pro: Panel mở bằng biểu tượng trên activity bar, không cần file mồi.
* Con: Sidebar hẹp, nên bố cục ba cột phải xếp dọc. Bố cục xếp dọc không giữ được cách GitKraken
  đặt graph và chi tiết commit cạnh nhau, mà đó là bố cục chủ dự án đã chọn.

### Alternative 3: Custom editor mở một `.orca-graph` chưa tồn tại

* Con: Không chạy được. Spike cho thấy tab báo `ENOENT` thay vì hiện custom editor.

### Alternative 4: Custom editor với `newFiles` (file untitled)

* Con: Orca vẫn ghi file `untitled-N.<đuôi>` xuống thư mục gốc của worktree, nên không tránh được
  việc ghi file.
* Con: Chỉ người dùng mới tạo được file này, qua menu + hoặc command palette. Worker và lệnh của
  plugin không gọi được (enum của `commands.run` không có mục new-file).
* Con: Mỗi lần mở để lại thêm một file `untitled-N`, vì file có template thì không bị xoá khi đóng.

### Alternative 5: Tab trình duyệt trỏ tới một server cục bộ do worker chạy

* Con: Trang trong tab trình duyệt không có cầu `orca.plugin` và không có biến theme của Orca.
* Con: Chưa kiểm được worker có mở cổng được không. Nếu mở được, plugin có thêm một cổng mạng cục bộ
  cần bảo vệ.

## Decision

We choose Alternative 1: Custom editor, file mồi `.orca-graph` và một dòng trong `.git/info/exclude`.

### Selection Rationale

Đây là phương án duy nhất vừa có chiều rộng cho bố cục ba cột, vừa mở được bằng lệnh. Spike đã chứng
minh cả hai phần mà phương án này dựa vào: worker chạy được `git`, và editor biết worktree chủ của tab.
Chi phí ghi đĩa chỉ là một file 0 byte cho mỗi worktree và một dòng cho mỗi repo. Dòng exclude giữ
`git status` sạch.

### Rejection Rationale

* Alternative 2 bị loại vì sidebar hẹp, không giữ được bố cục ba cột mà chủ dự án đã chọn.
* Alternative 3 bị loại vì spike cho thấy Orca không mở custom editor cho file chưa tồn tại.
* Alternative 4 bị loại vì vẫn ghi file, worker không tự động hoá được, và file untitled tích lại theo
  thời gian.
* Alternative 5 bị loại vì mất cầu tới worker và theme của Orca, và vì thêm một cổng mạng chưa kiểm.

## Consequences

### Positive Impact

* Graph tab có bố cục ba cột như prototype biến thể A.
* Mỗi worktree có Graph tab riêng, và tab tô đậm lane của chính worktree đó.
* `git status` không đổi sau khi mở graph.

### Negative Impact

* File `.orca-graph` hiện trong file explorer của Orca khi bật hiện dotfile.
* `git clean -fdX` xoá file mồi. Lần mở graph kế tiếp, plugin tạo lại file.
* Nếu ai đó xoá dòng `.orca-graph` khỏi `info/exclude`, file lại hiện là untracked. Plugin chỉ thêm
  lại dòng này ở lần mở graph kế tiếp.
* Tab không đi theo người dùng khi đổi workspace. Muốn xem graph ở worktree khác thì chạy lại lệnh.
* Frame của editor chỉ nạp khi tab được hiện. Tab mở ngầm ở worktree khác chưa chạy gì cho tới lúc đó.
* Plugin cần người dùng duyệt các quyền `trusted-worker`, `workspace:read`, `workspace:write` và `notifications:show`.

### Follow-up Actions

* [x] Viết phần tạo file mồi và dòng exclude, có kiểm `git check-ignore` trước khi ghi, kèm test.
* [ ] Đánh giá lại ADR này khi Orca có API cho plugin mở một tab ở vùng chính mà không cần file.

## Related ADRs

* Không có.
