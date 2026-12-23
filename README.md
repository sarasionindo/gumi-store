# GUMI STORE

Starter website toko preloved dengan tema pink, katalog, kategori, checkout, invoice, panel admin, reservasi stok 15 menit, dan integrasi Midtrans Snap.

## Penting sebelum online
Project ini **belum di-hosting dan belum siap menerima pembayaran sungguhan**. Kamu perlu hosting Node.js dengan penyimpanan persisten untuk database SQLite, HTTPS, dan akun Midtrans yang sudah aktif. Uji seluruh alur di Sandbox terlebih dahulu.

## Menjalankan lokal
1. Install Node.js versi LTS.
2. Salin `.env.example` menjadi `.env`.
3. Isi `ADMIN_KEY` dengan password admin yang kuat.
4. `npm install`
5. `npm start`
6. Buka `http://localhost:3000` dan panel admin di `/admin.html`.

## Pengaturan Midtrans
Isi `MIDTRANS_SERVER_KEY`, `MIDTRANS_CLIENT_KEY`, `MIDTRANS_IS_PRODUCTION`, dan `BASE_URL` pada environment hosting. Atur URL notifikasi Midtrans menjadi:
`https://alamat-toko-kamu/api/midtrans/notification`

Jangan pernah membagikan Server Key, password admin, OTP, atau kredensial akun kepada siapa pun. Gunakan Sandbox sebelum Production.

## Admin
Buka `/admin.html`, masukkan nilai `ADMIN_KEY`, lalu kelola kategori dan produk. Foto produk sementara dimasukkan menggunakan URL HTTPS yang dapat diakses publik.

## Catatan teknis
- Reservasi 15 menit dan pemeriksaan stok dilakukan di server.
- Konfirmasi pembayaran berasal dari notifikasi Midtrans, bukan dari tombol di browser.
- Untuk deployment, gunakan disk persisten dan tetapkan `DB_PATH` ke lokasi disk tersebut.
- Ini starter project yang perlu diuji, ditinjau keamanannya, dan disesuaikan sebelum dipakai untuk transaksi nyata.
