# GUMI STORE

Website toko preloved dengan tema pink, katalog produk, kategori, detail produk, pilihan ukuran, checkout, invoice, panel admin, dan sistem pembayaran QRIS manual.

## Fitur Utama

- Katalog produk dan kategori.
- Detail produk beserta foto, deskripsi, harga, stok, dan ukuran.
- Checkout dengan reservasi stok otomatis selama 30 menit.
- Invoice dengan nomor pesanan dan QRIS.
- Upload bukti pembayaran melalui WhatsApp admin.
- Verifikasi pembayaran secara manual oleh admin.
- Produk otomatis menjadi terjual setelah pembayaran disetujui.
- Reservasi otomatis kedaluwarsa dan stok dilepaskan kembali.
- Panel admin untuk mengelola kategori, produk, pesanan, dan foto produk.
- Penyimpanan data menggunakan Supabase.

## Teknologi

- Node.js
- Express.js
- Supabase
- Supabase Storage
- Multer
- express-rate-limit
- Docker

## Menjalankan Secara Lokal

1. Install Node.js.
2. Salin `.env.example` menjadi `.env`.
3. Isi konfigurasi environment sesuai project Supabase.
4. Install dependency:

   ```bash
   npm install
   ```

5. Jalankan server:

   ```bash
   npm start
   ```

6. Buka website:

   `http://localhost:3000`

7. Panel admin:

   `http://localhost:3000/admin.html`

## Environment Variables

Konfigurasi yang diperlukan:

- `PORT`
- `ADMIN_KEY`
- `SUPABASE_URL`
- `SUPABASE_SECRET_KEY`
- `APP_BASE_URL`
- `NODE_ENV`
- `TRUST_PROXY_HOPS`

Jangan pernah mengunggah file `.env` ke GitHub atau membagikan secret key Supabase dan password admin.

## Sistem Pembayaran

GUMI STORE menggunakan QRIS manual.

Alur pembayaran:

1. Customer melakukan checkout.
2. Produk direservasi selama 30 menit.
3. Customer menerima invoice dan QRIS.
4. Customer melakukan pembayaran.
5. Customer mengirim detail pesanan dan bukti pembayaran melalui WhatsApp admin.
6. Admin memeriksa pembayaran secara manual.
7. Setelah disetujui, status pembayaran berubah menjadi paid dan produk menjadi sold.
8. Jika waktu reservasi habis, pesanan kedaluwarsa dan stok dilepaskan kembali.

Pembayaran tidak dikonfirmasi otomatis oleh Midtrans atau payment gateway.

## Admin

Panel admin tersedia di `/admin.html`.

Admin dapat:
- Mengelola kategori.
- Menambahkan dan mengubah produk.
- Mengatur harga, stok, deskripsi, foto, dan ukuran.
- Melihat pesanan.
- Memverifikasi pembayaran secara manual.

Akses admin dilindungi menggunakan `ADMIN_KEY`.

## Deployment

Project disiapkan untuk deployment menggunakan Docker pada layanan hosting yang mendukung aplikasi Node.js.

Sebelum deployment:

- Pastikan seluruh environment variables sudah diatur.
- Gunakan HTTPS.
- Gunakan `NODE_ENV=production`.
- Atur `TRUST_PROXY_HOPS` sesuai konfigurasi reverse proxy hosting.
- Pastikan Supabase dan Storage sudah dikonfigurasi dengan benar.
- Jangan masukkan file `.env` ke dalam repository.

## Keamanan

- Validasi input pada server.
- Pembatasan ukuran dan format upload gambar.
- Proteksi endpoint admin.
- Rate limiting untuk endpoint tertentu.
- Validasi akses invoice menggunakan token.
- Penggunaan secret key Supabase hanya pada server.
- Security headers pada respons HTTP.

## Catatan

Project ini masih harus melalui pengujian akhir sebelum digunakan untuk transaksi sungguhan.

Pastikan seluruh alur checkout, pembayaran, kedaluwarsa reservasi, upload gambar, dan persetujuan admin telah diuji kembali pada lingkungan hosting.
