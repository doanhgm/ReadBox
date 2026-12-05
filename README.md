# ReadBox

Ứng dụng đọc EPUB, PDF và sách điện tử trên Android. Bản web dành cho iPhone nằm trong [thư mục web](web/).

## Android

Tải `ReadBox.apk` từ [Releases](https://github.com/doanhgm/ReadBox/releases). ReadBox hỗ trợ Android 6.0 trở lên và dùng thư mục `/ReadM8` hiện có để lưu sách. Vuốt ngang trong EPUB để đọc tiếp hoặc quay lại, kể cả khi đã tới đầu hoặc cuối chương. Bạn cũng có thể cuộn dọc trong chương.

Build APK với JDK 17, Gradle 8.4 và Android SDK 34.

```sh
gradle :app:assembleDebug
```

## Web

Build bằng `npm ci` và `npm run build` trong thư mục `web/`. Kết quả nằm trong `web/dist/`. [Mở ReadBox web](https://readbox-ios.minh-tung-9034.chatgpt.site/)
