# GUMI STORE 🩷

Website toko preloved dengan sistem pembayaran QRIS manual.

Fitur:
- Katalog produk dan kategori.
- Panel admin untuk mengelola produk.
- Upload foto produk.
- Checkout dan invoice pembelian.
- Reservasi stok selama 30 menit.
- Pembayaran menggunakan QRIS manual.
- Konfirmasi pembayaran oleh admin.
- Pelepasan reservasi otomatis saat invoice kedaluwarsa.
- Database menggunakan Supabase PostgreSQL.

## Teknologi

- Node.js
- Express.js
- Supabase PostgreSQL
- Supabase Storage
- HTML, CSS, JavaScript
- Multer

## Menjalankan secara lokal

1. Install Node.js versi LTS.
2. Clone repository ini.
3. Masuk ke folder project.
4. Jalankan `npm install`.
5. Salin `.env.example` menjadi `.env`.
6. Isi environment variable yang diperlukan.
7. Jalankan `npm start`.
8. Buka `http://localhost:3000`.

## Environment Variables

| Variable | Keterangan |
|---|---|
| PORT | Port server, default 3000 |
| ADMIN_KEY | Password panel admin, minimal 24 karakter |
| SUPABASE_URL | URL project Supabase |
| SUPABASE_SECRET_KEY | Secret key Supabase |
| APP_BASE_URL | Alamat website yang digunakan untuk membuat link invoice |

Jangan pernah mengunggah file `.env` atau secret key ke GitHub.

## Database Supabase

Tabel yang digunakan:

- `categories`
- `products`
- `orders`
- `order_items`

Tabel `payments` tersedia pada database, tetapi sistem pembayaran QRIS manual saat ini tidak menggunakan integrasi pembayaran otomatis.

Fungsi database:

- `reserve_product_order`
- `mark_order_paid`
- `expire_pending_orders`
- `release_order_reservation`

Backend menggunakan Supabase secret key. Jangan pernah memasukkan key tersebut ke kode frontend.

## Supabase Storage

Buat bucket Storage dengan nama:

`product-images`

Bucket digunakan untuk menyimpan foto produk.

Upload foto hanya dapat dilakukan melalui panel admin yang dilindungi ADMIN_KEY.

## Sistem Pembayaran QRIS Manual

1. Pembeli memilih produk dan mengisi data checkout.
2. Sistem membuat pesanan dan mereservasi stok selama 30 menit.
3. Pembeli diarahkan ke halaman invoice.
4. Pembeli melakukan pembayaran menggunakan QRIS.
5. Pembeli mengirimkan invoice dan bukti pembayaran melalui WhatsApp admin.
6. Admin memeriksa transaksi pada rekening atau aplikasi QRIS.
7. Setelah pembayaran benar-benar diterima, admin mengonfirmasi pesanan melalui panel admin.

Pembayaran tidak diverifikasi secara otomatis oleh sistem.

Jangan mengonfirmasi pembayaran hanya berdasarkan screenshot bukti transfer. Pastikan dana benar-benar diterima.

## Kedaluwarsa Reservasi

- Reservasi berlaku selama 30 menit.
- Jika pembayaran belum dikonfirmasi sampai batas waktu, pesanan kedaluwarsa.
- Stok produk dilepaskan kembali agar dapat dibeli oleh pelanggan lain.
- Pemeriksaan kedaluwarsa dipicu oleh request ke server, belum menggunakan scheduler terpisah.

## Panel Admin

Buka:

`/admin.html`

Masukkan ADMIN_KEY untuk mengelola kategori, produk, foto, dan pesanan.

Admin bertanggung jawab memeriksa pembayaran sebelum menyetujui pesanan.

## Deployment

Website direncanakan menggunakan:

- Render sebagai hosting Node.js.
- Supabase sebagai database dan penyimpanan foto.

Pastikan environment variable berikut sudah diatur di Render:

- `PORT` (dikelola oleh Render).
- `ADMIN_KEY`
- `SUPABASE_URL`
- `SUPABASE_SECRET_KEY`
- `APP_BASE_URL`

Untuk production, gunakan alamat website HTTPS.

## Catatan Keamanan

- Jangan pernah mengunggah `.env` ke GitHub.
- Jangan membagikan Supabase secret key.
- Gunakan ADMIN_KEY yang kuat dan tidak mudah ditebak.
- Jangan mengonfirmasi pesanan sebelum pembayaran benar-benar diterima.
- Lakukan pengujian seluruh alur sebelum website digunakan untuk transaksi pelanggan.
