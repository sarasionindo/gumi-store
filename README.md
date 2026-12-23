# GUMI STORE 🩷

Website toko preloved dengan fitur:
- Katalog produk dan kategori.
- Panel admin untuk mengelola produk.
- Checkout dan invoice pembelian.
- Reservasi stok selama 15 menit.
- Pembayaran melalui Midtrans Snap.
- Database menggunakan Supabase PostgreSQL.

## Teknologi
- Node.js
- Express.js
- Supabase PostgreSQL
- Midtrans Snap
- HTML, CSS, JavaScript

## Menjalankan secara lokal

1. Install Node.js versi LTS.
2. Clone repository ini.
3. Jalankan `npm install`.
4. Salin `.env.example` menjadi `.env`.
5. Isi seluruh environment variable yang diperlukan.
6. Jalankan `npm start`.
7. Buka `http://localhost:3000`.

## Environment Variables

| Variable | Keterangan |
|---|---|
| PORT | Port server |
| ADMIN_KEY | Password panel admin |
| SUPABASE_URL | URL project Supabase |
| SUPABASE_SECRET_KEY | Secret key Supabase |
| MIDTRANS_SERVER_KEY | Server Key Midtrans |
| MIDTRANS_CLIENT_KEY | Client Key Midtrans |
| MIDTRANS_IS_PRODUCTION | false untuk Sandbox |
| APP_BASE_URL | Alamat website |

Jangan pernah mengunggah file `.env` atau secret key ke GitHub.

## Database Supabase

Project membutuhkan tabel:
- categories
- products
- orders
- order_items
- payments

Fungsi database:
- `reserve_product_order`
- `mark_order_paid`
- `expire_pending_orders`
- `release_order_reservation`

Backend menggunakan Supabase secret key. Jangan pernah memasukkan key tersebut ke kode frontend.

## Pembayaran Midtrans

Gunakan Sandbox terlebih dahulu.

URL notifikasi Midtrans:

`https://alamat-toko-kamu/api/midtrans/notification`

Pembayaran dinyatakan berhasil berdasarkan notifikasi pembayaran yang diverifikasi oleh server.

## Panel Admin

Buka:

`/admin.html`

Masukkan ADMIN_KEY untuk mengelola kategori dan produk.

## Deployment

Website direncanakan menggunakan Render sebagai hosting Node.js dan Supabase sebagai database.

Pastikan seluruh environment variable sudah diatur di Render.

## Catatan Penting

- Reservasi produk dirancang selama 15 menit.
- Pemeriksaan kedaluwarsa saat ini dipicu oleh request ke server, belum menggunakan scheduler terpisah.
- Uji seluruh alur checkout dan pembayaran di Sandbox sebelum Production.
- Jangan gunakan website untuk menerima pembayaran sungguhan sebelum seluruh pengujian dan konfigurasi selesai.
