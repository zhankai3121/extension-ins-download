Chrome Web Store 上架文案 / Listing Copy

六個語系，對應 _locales/：en（預設）、zh_TW、ja、ko、vi、th。

這份檔案全部是純文字，沒有任何 markdown 標記。商店的說明欄不解析 markdown，
貼進去的星號和井字號都會原樣顯示成符號，所以這裡一個都不放。

各欄位的實際來源：

  NAME                  來自 manifest.json 的 __MSG_appName__，文字在
                        _locales/<語系>/messages.json。後台唯讀。

  SUMMARY               來自 __MSG_appDesc__，同上。後台唯讀。上限 132 字元。

  DETAILED DESCRIPTION  只存在於後台，而且要逐語系各貼一次：
                        Store listing → 語言選單 → Description。

所以下面的 NAME 與 SUMMARY 只是記錄目前實際會顯示的內容；要改必須編輯
messages.json 再重新上傳，不是在後台打字。只有 DETAILED DESCRIPTION 是手貼的。


============================================================
English
============================================================

NAME
Downloader for Instagram — IG Video, Picture & GIF Saver

SUMMARY
Save Instagram photos, videos and reels as a ZIP, or turn any video into a GIF. Runs 100% locally.

DETAILED DESCRIPTION
Downloader for Instagram lets you save Instagram photos and videos straight to your computer while you browse — simple, and with no third-party login.

Key features
- Whole profile: grab every post from an account in one click.
- Saved collections: download an entire saved folder from its page.
- Stories: download all of an account's current Stories, or just the one you're viewing.
- Single post / Reels: a "Download" button appears right in the action bar, next to Share.
- Feed: every post gets its own download button.
- Grid thumbnails: hover a thumbnail to reveal a download button and grab individual items.
- Carousel albums: download "this slide" or the "whole album".
- Video to GIF: videos and Reels get a GIF button that converts and downloads the clip as an animated GIF (width, frame rate and length are configurable).

Thoughtful details
- No manual scrolling — it pages through Instagram's API to collect everything.
- Auto naming: files are named "account_date_time_code" for easy sorting.
- Smart packaging: single files save as-is; multiple files are zipped, with auto-splitting for large batches.
- Live progress in the top-right corner; GIF jobs report the frames encoded so far.
- Always grabs the highest available quality.
- GIFs are encoded entirely on your machine — nothing is uploaded, and no extra tools are needed.

Privacy
- Everything runs locally in your browser. No server, no data collection, no tracking.
- You must be logged into your own Instagram account, and you can only download content you can already see (public accounts, or people you follow).

Notice
This tool is for personal backup and offline viewing only. Please respect creators' rights and Instagram's Terms of Service. Do not use it for unauthorized reproduction or distribution.


============================================================
繁體中文 (zh_TW)
============================================================

NAME
Downloader for Instagram — IG 影片、圖片、GIF 下載

SUMMARY
下載 Instagram 照片、影片、Reels 與限動，或把影片直接轉成 GIF。全程在本機執行。

DETAILED DESCRIPTION
Downloader for Instagram 讓你在瀏覽 Instagram 時，直接把照片與影片存到電腦，操作簡單、不需登入第三方服務。

主要功能
- 個人檔案整批下載：一鍵抓取整個帳號的貼文。
- 珍藏收藏夾：在收藏夾頁面一次下載整本珍藏。
- 限動 Stories：下載某帳號目前的全部限動，或只下載當下這則。
- 單篇貼文 / Reels：貼文動作列（分享旁）直接出現「下載」按鈕。
- 動態牆 (Feed)：每篇貼文都有自己的下載按鈕。
- 格狀縮圖：滑過縮圖即出現下載鈕，挑你要的單獨抓。
- 輪播相簿：可下載「目前這張」或「整本相簿」。
- 影片轉 GIF：影片與 Reels 上多一顆 GIF 鈕，直接轉成動態 GIF 下載（寬度、幀率、長度可在設定調整）。

貼心設計
- 免手動捲動：直接透過 Instagram API 翻頁抓齊全部內容。
- 自動命名：檔名為「帳號_日期_時間_代碼」，整理超方便。
- 智慧打包：單張直接存原始檔，多張自動壓成 ZIP，大量還會自動分卷。
- 即時進度：畫面右上角顯示下載進度，GIF 轉檔則顯示已完成幀數。
- 一律取用可得的最高畫質。
- GIF 全部在本機編碼，不上傳任何伺服器，也不需要額外安裝工具。

隱私說明
- 全部在你的瀏覽器本機執行，沒有伺服器、不收集資料、不追蹤。
- 需先登入你自己的 Instagram 帳號，且只能下載你看得到的內容（公開帳號，或你已追蹤的對象）。

使用須知
本工具僅供個人備份與離線觀看使用。請尊重內容創作者的權利，並遵守 Instagram 的服務條款；請勿用於未經授權的重製或散布。


============================================================
日本語 (ja)
============================================================

NAME
Downloader for Instagram — IG 動画・画像・GIF 保存

SUMMARY
Instagram の写真・動画・リール・ストーリーズを ZIP で保存、動画は GIF に変換。すべて端末内で処理します。

DETAILED DESCRIPTION
Downloader for Instagram は、Instagram を見ながら写真や動画をそのままパソコンに保存できる拡張機能です。操作はシンプルで、第三者サービスへのログインは必要ありません。

主な機能
- プロフィール一括：アカウントの全投稿をワンクリックで取得。
- 保存済みコレクション：コレクションのページからフォルダを丸ごとダウンロード。
- ストーリーズ：アカウントの現在のストーリーズをすべて、または表示中の 1 件だけ。
- 単一投稿 / リール：アクションバーのシェアの隣に「ダウンロード」ボタンが表示されます。
- フィード：投稿ごとに専用のダウンロードボタンが付きます。
- グリッドのサムネイル：サムネイルにカーソルを合わせるとダウンロードボタンが現れ、個別に取得できます。
- カルーセル投稿：「現在のスライド」または「アルバム全体」を選んでダウンロード。
- 動画を GIF に：動画とリールに GIF ボタンが追加され、アニメーション GIF に変換して保存します（幅・フレームレート・長さは設定で変更可能）。

細やかな配慮
- 手動スクロールは不要 — Instagram の API をページ送りしてすべて収集します。
- 自動命名：ファイル名は「アカウント_日付_時刻_コード」。並べ替えが簡単です。
- スマートな梱包：1 件ならそのまま保存、複数なら ZIP にまとめ、大量の場合は自動で分割します。
- 進捗は画面右上にリアルタイム表示。GIF 変換ではエンコード済みのフレーム数を表示します。
- 常に利用可能な最高画質を取得します。
- GIF の変換はすべて端末内で行われます。アップロードは一切なく、追加のツールも必要ありません。

プライバシー
- すべてブラウザ内で動作します。サーバーなし、データ収集なし、追跡なし。
- ご自身の Instagram アカウントにログインしている必要があり、すでに閲覧できる内容（公開アカウント、またはフォロー中のアカウント）のみダウンロードできます。

ご注意
本ツールは個人的なバックアップとオフライン閲覧のみを目的としています。クリエイターの権利と Instagram の利用規約を尊重してください。無断での複製や配布には使用しないでください。


============================================================
한국어 (ko)
============================================================

NAME
Downloader for Instagram — IG 동영상·사진·GIF 저장

SUMMARY
Instagram 사진, 동영상, 릴스, 스토리를 ZIP으로 저장하거나 동영상을 GIF로 변환합니다. 모두 내 기기에서 처리됩니다.

DETAILED DESCRIPTION
Downloader for Instagram은 Instagram을 둘러보면서 사진과 동영상을 바로 컴퓨터에 저장할 수 있게 해 줍니다. 사용법은 간단하고, 다른 서비스에 로그인할 필요가 없습니다.

주요 기능
- 프로필 전체: 클릭 한 번으로 계정의 모든 게시물을 가져옵니다.
- 저장된 컬렉션: 컬렉션 페이지에서 폴더 전체를 내려받습니다.
- 스토리: 계정의 현재 스토리를 전부, 또는 지금 보고 있는 한 개만.
- 개별 게시물 / 릴스: 작업 표시줄의 공유 버튼 옆에 ‘다운로드’ 버튼이 나타납니다.
- 피드: 게시물마다 각자의 다운로드 버튼이 붙습니다.
- 그리드 썸네일: 썸네일에 마우스를 올리면 다운로드 버튼이 나타나 원하는 것만 받을 수 있습니다.
- 여러 장 게시물: ‘현재 슬라이드’ 또는 ‘앨범 전체’를 골라 받습니다.
- 동영상을 GIF로: 동영상과 릴스에 GIF 버튼이 생겨 움직이는 GIF로 변환해 저장합니다 (너비, 프레임 레이트, 길이 조절 가능).

세심한 부분
- 수동 스크롤이 필요 없습니다 — Instagram API를 페이지 단위로 넘기며 전부 수집합니다.
- 자동 이름 지정: 파일 이름이 ‘계정_날짜_시간_코드’ 형식이라 정렬이 쉽습니다.
- 스마트 패키징: 한 개면 원본 그대로, 여러 개면 ZIP으로 묶고, 양이 많으면 자동으로 나눕니다.
- 진행률은 오른쪽 위에 실시간으로 표시되며, GIF 작업은 인코딩된 프레임 수를 알려 줍니다.
- 언제나 사용 가능한 최고 화질로 받습니다.
- GIF 인코딩은 전부 사용자 기기에서 이루어집니다. 업로드도, 추가 도구도 필요 없습니다.

개인정보
- 모든 처리가 브라우저 안에서 이루어집니다. 서버도, 데이터 수집도, 추적도 없습니다.
- 본인의 Instagram 계정에 로그인해야 하며, 이미 볼 수 있는 콘텐츠(공개 계정 또는 팔로우 중인 계정)만 내려받을 수 있습니다.

유의 사항
이 도구는 개인적인 백업과 오프라인 감상 용도로만 사용해야 합니다. 창작자의 권리와 Instagram 서비스 약관을 존중해 주세요. 무단 복제나 배포에 사용하지 마세요.


============================================================
Tiếng Việt (vi)
============================================================

NAME
Downloader for Instagram — Tải video, ảnh & GIF từ IG

SUMMARY
Lưu ảnh, video, Reels và Tin từ Instagram thành ZIP, hoặc chuyển video thành GIF. Chạy hoàn toàn trên máy bạn.

DETAILED DESCRIPTION
Downloader for Instagram giúp bạn lưu ảnh và video từ Instagram thẳng về máy tính ngay trong lúc đang xem — đơn giản, và không cần đăng nhập vào bất kỳ dịch vụ bên thứ ba nào.

Tính năng chính
- Trọn trang cá nhân: lấy mọi bài viết của một tài khoản chỉ với một cú nhấp.
- Bộ sưu tập đã lưu: tải trọn một thư mục ngay từ trang bộ sưu tập.
- Tin (Stories): tải toàn bộ Tin hiện có của một tài khoản, hoặc chỉ Tin bạn đang xem.
- Bài viết lẻ / Reels: nút “Tải xuống” xuất hiện ngay trên thanh thao tác, cạnh nút chia sẻ.
- Bảng tin: mỗi bài viết có nút tải riêng.
- Ảnh thu nhỏ dạng lưới: rê chuột lên ảnh thu nhỏ để hiện nút tải và lấy từng mục riêng lẻ.
- Bài nhiều ảnh: chọn tải “ảnh đang xem” hoặc “trọn album”.
- Video thành GIF: video và Reels có thêm nút GIF, chuyển và tải clip thành ảnh GIF động (chỉnh được chiều rộng, tốc độ khung hình và độ dài).

Những chi tiết chu đáo
- Không cần cuộn thủ công — tiện ích lật trang qua API của Instagram để thu thập tất cả.
- Tự đặt tên: tệp được đặt theo dạng “tài khoản_ngày_giờ_mã”, dễ sắp xếp.
- Đóng gói thông minh: một tệp thì lưu nguyên trạng; nhiều tệp thì nén ZIP, và tự chia nhỏ khi số lượng lớn.
- Tiến trình hiện trực tiếp ở góc trên bên phải; tác vụ GIF báo số khung hình đã mã hoá.
- Luôn lấy chất lượng cao nhất hiện có.
- GIF được mã hoá hoàn toàn trên máy bạn — không tải lên đâu cả, và không cần công cụ nào khác.

Quyền riêng tư
- Mọi thứ chạy cục bộ trong trình duyệt của bạn. Không máy chủ, không thu thập dữ liệu, không theo dõi.
- Bạn phải đăng nhập tài khoản Instagram của chính mình, và chỉ tải được nội dung bạn đã xem được (tài khoản công khai, hoặc người bạn đang theo dõi).

Lưu ý
Công cụ này chỉ dành cho việc sao lưu cá nhân và xem ngoại tuyến. Vui lòng tôn trọng quyền của nhà sáng tạo và Điều khoản dịch vụ của Instagram. Không dùng để sao chép hoặc phát tán trái phép.


============================================================
ไทย (th)
============================================================

NAME
Downloader for Instagram — ดาวน์โหลดวิดีโอ รูป และ GIF จาก IG

SUMMARY
บันทึกรูป วิดีโอ Reels และสตอรี่จาก Instagram เป็น ZIP หรือแปลงวิดีโอเป็น GIF ทำงานบนเครื่องคุณทั้งหมด

DETAILED DESCRIPTION
Downloader for Instagram ช่วยให้คุณบันทึกรูปและวิดีโอจาก Instagram ลงเครื่องได้ทันทีขณะกำลังเปิดดู ใช้งานง่าย และไม่ต้องเข้าสู่ระบบบริการอื่นใด

ความสามารถหลัก
- ทั้งโปรไฟล์: ดึงทุกโพสต์ของบัญชีหนึ่งได้ในคลิกเดียว
- คอลเลกชันที่บันทึกไว้: ดาวน์โหลดทั้งโฟลเดอร์จากหน้าคอลเลกชัน
- สตอรี่: ดาวน์โหลดสตอรี่ทั้งหมดที่บัญชีนั้นมีอยู่ตอนนี้ หรือเฉพาะอันที่กำลังดู
- โพสต์เดี่ยว / Reels: ปุ่ม “ดาวน์โหลด” จะปรากฏบนแถบเครื่องมือ ข้างปุ่มแชร์
- ฟีด: ทุกโพสต์มีปุ่มดาวน์โหลดของตัวเอง
- ภาพย่อแบบตาราง: วางเมาส์บนภาพย่อเพื่อให้ปุ่มดาวน์โหลดปรากฏ แล้วเลือกเก็บเป็นรายชิ้น
- อัลบั้มหลายรูป: เลือกดาวน์โหลด “รูปที่แสดงอยู่” หรือ “ทั้งอัลบั้ม”
- วิดีโอเป็น GIF: วิดีโอและ Reels จะมีปุ่ม GIF สำหรับแปลงและดาวน์โหลดเป็นภาพเคลื่อนไหว GIF (ปรับความกว้าง เฟรมเรต และความยาวได้)

รายละเอียดที่ใส่ใจ
- ไม่ต้องเลื่อนเอง — ส่วนขยายจะไล่หน้าผ่าน API ของ Instagram เพื่อเก็บให้ครบ
- ตั้งชื่อให้อัตโนมัติ: ไฟล์จะชื่อในรูปแบบ “บัญชี_วันที่_เวลา_รหัส” จัดเรียงง่าย
- จัดแพ็กอย่างฉลาด: ไฟล์เดียวบันทึกตามเดิม หลายไฟล์บีบเป็น ZIP และแบ่งอัตโนมัติเมื่อมีจำนวนมาก
- แสดงความคืบหน้าแบบเรียลไทม์ที่มุมขวาบน งาน GIF จะบอกจำนวนเฟรมที่เข้ารหัสแล้ว
- เลือกคุณภาพสูงสุดที่มีให้เสมอ
- GIF เข้ารหัสบนเครื่องคุณทั้งหมด ไม่มีการอัปโหลด และไม่ต้องติดตั้งเครื่องมือเพิ่ม

ความเป็นส่วนตัว
- ทุกอย่างทำงานบนเบราว์เซอร์ของคุณ ไม่มีเซิร์ฟเวอร์ ไม่เก็บข้อมูล ไม่มีการติดตาม
- คุณต้องเข้าสู่ระบบบัญชี Instagram ของคุณเอง และดาวน์โหลดได้เฉพาะเนื้อหาที่คุณมองเห็นอยู่แล้ว (บัญชีสาธารณะ หรือคนที่คุณติดตาม)

ข้อควรทราบ
เครื่องมือนี้มีไว้เพื่อการสำรองข้อมูลส่วนตัวและการดูแบบออฟไลน์เท่านั้น โปรดเคารพสิทธิ์ของผู้สร้างและข้อกำหนดในการให้บริการของ Instagram อย่าใช้เพื่อทำซ้ำหรือเผยแพร่โดยไม่ได้รับอนุญาต
