# ADR-0004: Tìm và đánh dấu từ trong diff bằng CSS Custom Highlight API

## Status

Accepted

## Date

2026-12-09

## Context

Màn diff đã có split/inline, số dòng hai bên, tô dòng thay đổi và tô ký tự đổi. Người dùng cần thêm hai
việc: tìm một chuỗi trong diff và nhảy giữa các kết quả, và double-click một từ để tô mọi occurrence của
từ đó, với từ được click đậm hơn các từ còn lại. Diff được vẽ từ một unified patch thành các hàng; phần
chữ đổi nằm trong các span `.intra` lồng trong ô `.side`/`.text`, và mỗi bên của split là một pane cuộn
riêng. Thanh cuộn hiện mảnh, khó thấy, nên cũng cần đậm và rõ hơn.

Yêu cầu: không phá cấu trúc patch/intra, tìm được match vắt qua ranh giới `.intra`, không thêm thư viện
hay quyền mới, không làm mất vị trí cuộn khi repaint, và chạy trên Orca 1.4.298 (Chromium đã hỗ trợ
`::highlight` từ Chrome 105; plugin đã dùng `:has`).

## Decision Drivers

* Giữ nguyên markup hàng, số dòng và span `.intra` để split/inline, tô dòng và điều hướng block không đổi.
* Tìm được một chuỗi nằm vắt qua nhiều text node/`.intra`.
* Không thêm dependency, capability hay quyền mới.
* Không reset vị trí cuộn của pane khi tick 10 giây hoặc đổi Split/Inline.
* Tìm trên cả hai bên của split, vì cả hai bên đều đang hiển thị.

## Considered Alternatives

### Alternative 1: Bọc text node bằng `<mark>`

Duyệt text node, cắt tại vị trí match và chèn `<mark>` cho mỗi occurrence, gỡ khi đổi từ khoá.

* Pro: style tự do bằng CSS, có thể copy/đọc được, không phụ thuộc API mới.
* Con: phải sửa DOM của patch; match vắt qua hai `.intra` cần `Range.surroundContents` và dễ ném lỗi khi
  range chứa phần tử; hàng nghìn match làm DOM phình và mỗi lần gõ phím phải dựng lại; dễ để lại markup cũ
  khi repaint.

### Alternative 2: CSS Custom Highlight API

Dựng `Range` cho từng match trên chuỗi đã ghép của mỗi ô, đăng ký vào `CSS.highlights` với hai tên
(`diff-hit` cho mọi match, `diff-hit-active` cho match hiện tại), style bằng `::highlight(...)`.

* Pro: không sửa DOM, match vắt qua `.intra` vẫn dựng được bằng Range; xoá/set lại chỉ là vài lệnh trên
  registry; không thêm dependency.
* Con: cần Chromium 105+; `::highlight` chỉ style được background/color/text-decoration, không có
  border-radius hay padding; nội dung highlight không xuất hiện trong DOM nên screen reader không đọc được.

### Alternative 3: Vẽ overlay theo toạ độ

Tính `getBoundingClientRect` của từng match rồi vẽ các khối màu đè lên trên diff.

* Pro: kiểm soát hoàn toàn hình thức, không phụ thuộc API highlight.
* Con: phải tính lại toạ độ mỗi lần cuộn, đổi kích thước, đổi mode hay repaint; rất dễ lệch khi pane cuộn
  và khi font/zoom đổi; không có lợi ích so với Alternative 2.

### Alternative 4: Chỉ tìm ở bên mới

Chỉ dựng Range trên pane mới (và inline), bỏ qua pane cũ.

* Pro: không đếm trùng dòng context ở hai pane.
* Con: bỏ sót nội dung bên cũ (dòng bị xoá) — trái với yêu cầu "trong file"; người dùng đang nhìn cả hai bên.

## Decision

We choose Alternative 2: CSS Custom Highlight API.

### Selection Rationale

Range trên chuỗi ghép của từng ô giải quyết đúng bài toán match vắt qua `.intra` mà không đụng vào markup
patch. Registry highlight xoá/set lại rẻ, nên repaint do tick, đổi mode hay đổi scope không cần dựng lại
DOM. API đã có trong Chromium của Orca 1.4.298, không thêm quyền hay thư viện.

Search và word-highlight dùng chung một trạng thái và loại trừ nhau: gõ search thì bỏ word, double-click
thì bỏ search. Double-click khớp theo biên từ (Unicode letter/number/underscore), không phân biệt hoa
thường; search khớp chuỗi con, không phân biệt hoa thường.

### Rejection Rationale

* Alternative 1 bị loại vì phải sửa DOM của patch và xử lý match vắt qua `.intra` bằng `surroundContents`,
  dễ lỗi và nặng khi nhiều match.
* Alternative 3 bị loại vì chi phí tính lại toạ độ và rủi ro lệch khi cuộn/zoom, không có lợi ích bù lại.
* Alternative 4 bị loại vì bỏ sót nội dung bên cũ mà người dùng vẫn đang xem.

## Consequences

### Positive Impact

* Không đổi markup diff, số dòng hay `.intra`; split/inline và điều hướng block giữ nguyên.
* Search/word highlight dựng lại nhanh sau mỗi lần vẽ lại; vị trí cuộn của pane được giữ.
* Scrollbar của `.diff-body`/`.split-pane` đậm và rõ hơn nhờ `::-webkit-scrollbar` (10px, màu theo theme).

### Negative Impact

* Ở split, mỗi dòng context hiện ở cả hai pane nên được đếm hai lần; thứ tự nhảy là thứ tự DOM (hết pane
  cũ rồi sang pane mới).
* `::highlight` không đọc được bởi screen reader và không style được border/padding.
* Styling `::-webkit-scrollbar` biến thanh cuộn overlay thành thanh classic, chiếm khoảng 10px layout của
  mỗi pane.

### Follow-up Actions

* [ ] Tách phần tìm match/ánh xạ offset thành module thuần để test bằng `node:test`.
* [ ] Cân nhắc gộp match trùng của dòng context ở split và nhảy theo hàng thay vì theo DOM.
* [ ] Đo và thêm debounce/giới hạn match nếu diff rất lớn bị giật.
* [ ] Cập nhật ảnh `docs/screenshots/diff-pane.png` sau khi giao diện ổn định.

## Related ADRs

* ADR-0002: Màn diff đọc một unified patch do worker cắt theo chế độ
