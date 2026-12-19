# Rigger Studio Motion — APK

Pembungkus WebView native (tanpa AndroidX, tanpa izin INTERNET, tanpa pustaka native) sehingga APK kecil.
File aplikasi asli (`index.html` dan modul `.js`) ada di `app/src/main/assets/` dan TIDAK diubah.
`android-bridge.js` disisipkan otomatis saat runtime oleh `MainActivity`.

## Cara build tanpa komputer (cukup browser/HP)
1. Buat repo GitHub baru, unggah seluruh isi folder ini (termasuk `.github/`).
2. Tab **Actions** → **Build APK** → **Run workflow**.
3. Setelah hijau, unduh artifact `RiggerStudioMotion-apk`, ekstrak, pasang `app-release.apk`.

## Cara build di Android Studio
Buka folder ini → Build → Build Bundle(s)/APK(s) → Build APK(s). Pilih varian `release`.

## Import / Export
- Import: tombol impor di aplikasi membuka pemilih file Android (bisa pilih banyak file untuk .gltf + .bin + tekstur).
- Export: file tersimpan otomatis di `Download/RiggerStudio/` dan muncul toast konfirmasi.
