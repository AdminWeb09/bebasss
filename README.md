# TugasKu — Pengingat Tugas dengan Web Push Notification

Aplikasi web pengingat tugas yang tetap dapat memunculkan notifikasi meskipun website/tab sudah ditutup, menggunakan **Service Worker** dan **Web Push API (VAPID)**.

## Fitur Utama
- **Notifikasi Latar Belakang (Web Push):** Pengingat dikirim dari server ke Service Worker browser meski tab website ditutup.
- **Aksi Langsung di Notifikasi:** Tombol **Tandai Selesai** dan **Tunda 10 Menit** langsung dari popup notifikasi.
- **Pengulangan Tugas:** Sekali, Harian, dan Mingguan.
- **Manajemen Tugas Lengkap:** Kategori, prioritas, deadline, hitung mundur waktu pengingat, pencarian, filter, pengurutan, serta sinkronisasi real-time (SSE).
- **Siap PWA:** Dapat di-install ke desktop atau ponsel melalui browser.

## Menjalankan Aplikasi
```bash
npm install
npm start
```
Buka `http://localhost:3456` di browser, lalu klik **Aktifkan Notifikasi**.

## Build
```bash
npm run build
```
Hasil build tersedia di folder `dist/` (`server.js`, `storage.js`, `public/`, `package.json`, `package-lock.json`, `README.md`).
