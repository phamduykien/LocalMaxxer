# LocalMaxxer Web

[![Mở trong Google Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/phamduykien/LocalMaxxer/blob/main/LocalMaxxer.ipynb)

Để chạy trên Colab, chọn runtime GPU hỗ trợ Vulkan, thêm `NGROK_AUTHTOKEN` vào **Secrets** và chọn **Run all**. Ô cuối tạo URL HTTPS tạm thời. Hãy dùng runtime cho phép tương tác chính qua web theo [quy định Colab](https://research.google.com/colaboratory/faq.html). Các bước bên dưới dành cho máy chủ Linux tự quản lý.

Nếu ô 1 báo lỗi APT 100, mở lại notebook từ liên kết trên và chạy lại từ ô 1 trong cùng phiên. Bản mới dùng Vulkan tools và Node.js cục bộ khi cần, chỉ gọi APT cho các gói hệ thống còn thiếu. Nếu vẫn lỗi, xem các dòng `E:` trong đầu ra hoặc chạy `!tail -n 40 /content/lmx-colab/apt-install.log` trong một ô mới.

### Tự động dùng RAMDisk khi SSD thiếu chỗ

Tính năng mặc định tắt. Bật `USE_RAMDISK` ở ô **3b** trước khi khởi động hoặc đổi trực tiếp trong **Settings → Storage → Automatic RAM disk**. Lựa chọn trong web có hiệu lực cho các lượt tải tiếp theo đến khi server khởi động lại. Nếu đã gặp lỗi thiếu chỗ, bật tính năng rồi bấm **Retry**.

Khi bạn chọn tải một model, LocalMaxxer kiểm tra các tệp còn thiếu và ưu tiên SSD. Nếu thiếu chỗ, ứng dụng chọn nhóm tệp mới có tổng dung lượng nhỏ nhất đủ bù phần thiếu và vừa với `/dev/shm`. Ứng dụng chừa 16 GiB RAM cho hệ thống và engine, cùng 256 MiB dự phòng. Nếu không có nhóm phù hợp, quá trình tải dừng và báo lỗi. Một tệp đơn lẻ phải nằm trọn trên một thiết bị.

Ví dụ, nếu còn 235 GB SSD và đủ RAM, bản DeepSeek UD-IQ1_S sẽ dùng RAM cho tệp thứ 4 (24,36 GB). Model nhỏ hơn vẫn có thể nằm hoàn toàn trên SSD. Xem tên và dung lượng tệp được chọn ở **Settings → Storage**.

Tắt RAMDisk hoặc dừng web vẫn giữ các tệp đang có. Xóa model trong ứng dụng để giải phóng RAM. Khi runtime bị xóa, các tệp trong RAM và ổ đĩa tạm cũng mất. Nếu dùng thư mục model trên ổ đĩa lâu dài, hãy tải lại các tệp RAM đã mất.

### Máy chủ Linux

LocalMaxxer Web chạy model trên máy chủ và hiển thị giao diện chat trong trình duyệt trên máy cá nhân. Máy chủ không cần màn hình, môi trường desktop hay Electron.

Hướng dẫn này dùng máy chủ Linux và kết nối SSH. Nếu đã có sẵn tệp thực thi `lmx-engine` tương thích, bạn có thể bỏ qua bước biên dịch engine.

## 1. Chuẩn bị máy chủ

- Cài Node.js 22 trở lên và npm.
- Cài driver hỗ trợ Vulkan 1.3 cho GPU của máy chủ.
- Nếu biên dịch engine từ mã nguồn, cài Rust, Cargo, trình liên kết C và glslang.
- Chuẩn bị dung lượng đĩa cho model và quyền ghi vào thư mục lưu model.

Trên Ubuntu hoặc Debian, có thể cài các công cụ hệ thống sau khi đã cấu hình driver GPU.

```bash
sudo apt update
sudo apt install build-essential glslang-tools vulkan-tools
```

Kiểm tra phiên bản Node.js, npm và danh sách GPU mà Vulkan nhận diện.

```bash
node --version
npm --version
vulkaninfo --summary
```

## 2. Biên dịch engine

Chạy các lệnh sau từ thư mục gốc của dự án trên máy chủ, nơi có hai thư mục `app/` và `engine/`.

```bash
export LMX_GLSLANG="$(command -v glslang || command -v glslangValidator)"
cargo build --locked --release --manifest-path engine/Cargo.toml
```

Kết quả mặc định là `engine/target/release/lmx-engine`. Nếu dùng engine có sẵn, đặt đường dẫn tuyệt đối đến tệp thực thi trong cùng phiên terminal trước khi chạy web.

```bash
export LMX_ENGINE=/opt/localmaxxer/lmx-engine
```

## 3. Khởi động web

Từ thư mục gốc của dự án, chạy trên máy chủ

```bash
cd app
npm ci
npm run web
```

Giữ terminal này mở. Khi server khởi động, bạn sẽ thấy một dòng có dạng

```text
LocalMaxxer http://127.0.0.1:8787/#<mã-truy-cập>
```

**Giữ kín toàn bộ URL và nhật ký khởi động.** Mỗi lần khởi động, server tạo mã mới. Dùng `Ctrl+C` để dừng server. Những lần sau, chỉ cần chạy `npm run web` trong thư mục `app/` nếu các gói phụ thuộc chưa thay đổi.

## 4. Kết nối từ máy cá nhân

Máy chủ web chỉ lắng nghe trên `127.0.0.1`. Mở terminal trên **máy cá nhân**, thay `user` và `server` bằng tài khoản và địa chỉ SSH của bạn rồi chạy

```bash
ssh -N -L 8787:127.0.0.1:8787 user@server
```

Giữ kết nối SSH mở trong lúc sử dụng. Sao chép **toàn bộ URL** từ bước 3, bao gồm dấu `#` và mã phía sau, vào trình duyệt trên máy cá nhân. Nếu trình duyệt chạy ngay trên máy chủ, bạn có thể mở URL trực tiếp.

Nếu cổng 8787 trên máy cá nhân đang bận, có thể dùng cổng 9000 ở đầu máy cá nhân

```bash
ssh -N -L 9000:127.0.0.1:8787 user@server
```

Trong URL mở trên trình duyệt, đổi `:8787` thành `:9000` và giữ nguyên mã truy cập.

## 5. Bắt đầu chat

1. Chọn **Scan my hardware** để kiểm tra CPU, RAM và GPU của máy chủ.
2. Chọn giao diện và model phù hợp với tài nguyên máy chủ.
3. Mở **Settings → Models** để tải hoặc chọn model đã có. Model được lưu trên máy chủ.
4. Chọn **New chat** và gửi tin nhắn. Bạn có thể đính kèm tệp văn bản hoặc ảnh nếu model hỗ trợ.

### Dữ liệu và quyền truy cập

- Nên dùng một tab cho mỗi server. Các kết nối dùng chung engine, luồng phản hồi và thư mục model. Người có mã truy cập và kết nối được tới server có thể xem phản hồi đang phát và xóa model.
- Lịch sử chat, tùy chọn và tệp đính kèm được lưu trong bộ nhớ cục bộ của trình duyệt, không được ứng dụng mã hóa. Nội dung cần xử lý được gửi tới máy chủ. Xóa dữ liệu trang web sẽ xóa bản lưu trong trình duyệt.
- Trình duyệt phân tách dữ liệu theo địa chỉ và cổng. Hãy dùng cùng địa chỉ và cổng cho mỗi lần kết nối tới cùng máy chủ, và chọn cổng cục bộ riêng cho từng máy chủ khác nhau.
- Bản web chưa hỗ trợ Agent Tools, điều khiển máy tính, Jobs, tạo ảnh hoặc video, khóa PIN và cập nhật ứng dụng từ giao diện.

## 6. Cấu hình tùy chọn

Đặt các biến môi trường trên máy chủ trước khi chạy `npm run web`.

| Biến | Mặc định trên Linux | Công dụng |
| --- | --- | --- |
| `LMX_PORT` | `8787` | Cổng web trên máy chủ |
| `LMX_RAMDISK` | Không đặt | Linux dùng `0` để hiện công tắc ở trạng thái tắt, `1` để bật sẵn. Bỏ biến này để ẩn công tắc. |
| `LMX_ENGINE` | `engine/target/release/lmx-engine` | Tệp thực thi engine |
| `LMX_MODELS` | `models/` ở thư mục gốc dự án | Thư mục chứa model |
| `LMX_PROFILE` | `~/.localmaxxer-web` | Danh mục và trạng thái tải model |
| `LMX_GLSLANG` | Đặt ở bước 2 | Đường dẫn trình biên dịch shader khi build engine |

Ví dụ, để dùng model trên ổ đĩa khác và chạy server ở cổng 9090, chạy trong thư mục `app/`

```bash
LMX_MODELS=/data/models LMX_PORT=9090 npm run web
```

Trên máy cá nhân, dùng `ssh -N -L 9090:127.0.0.1:9090 user@server` rồi mở URL mới do server in ra.

## 7. Xử lý sự cố

| Hiện tượng | Cách kiểm tra |
| --- | --- |
| Không mở được trang | Kiểm tra tiến trình web và phiên SSH còn chạy. Đối chiếu cổng trong URL với cổng đầu tiên sau `-L`. |
| Trang yêu cầu mã hoặc báo mất kết nối | Mở lại toàn bộ URL của lần khởi động gần nhất. Nếu SSH vừa ngắt, kết nối lại trước khi tải lại trang. |
| `Engine not found` | Kiểm tra kết quả bước 2 hoặc đường dẫn `LMX_ENGINE` và quyền thực thi của tệp. |
| `cannot run glslang` | Chạy `command -v glslang || command -v glslangValidator` rồi đặt lại `LMX_GLSLANG` trước khi build. |
| Không thấy GPU | Chạy `vulkaninfo --summary` bằng tài khoản chạy web và kiểm tra driver trên máy chủ. |
| Không thấy model đã tải | Kiểm tra `LMX_MODELS` và quyền đọc thư mục của tài khoản chạy web. |
| Không thấy lịch sử chat | Kiểm tra đúng hồ sơ trình duyệt, địa chỉ và cổng đã dùng trước đó. |

Để kiểm tra giao diện được phục vụ qua HTTP, mã truy cập và luồng sự kiện với engine mô phỏng, chạy trong thư mục `app/`

```bash
npm run test:web
```

Bài kiểm thử này không tải model hay kiểm tra suy luận trên GPU.
