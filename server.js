require("dotenv").config();
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const Database = require("better-sqlite3");
const midtransClient = require("midtrans-client");

const app = express();
const db = new Database(process.env.DB_PATH || "gumi-store.sqlite");
db.pragma("journal_mode = WAL");
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

db.exec(`
CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS products (
 id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '',
 price INTEGER NOT NULL, image TEXT DEFAULT '', category_id INTEGER,
 status TEXT DEFAULT 'available', created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS orders (
 id TEXT PRIMARY KEY, buyer_name TEXT NOT NULL, phone TEXT NOT NULL,
 address TEXT NOT NULL, items_json TEXT NOT NULL, total INTEGER NOT NULL,
 status TEXT NOT NULL, expires_at INTEGER NOT NULL, snap_token TEXT,
 created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
`);
if (!db.prepare("SELECT COUNT(*) n FROM categories").get().n) {
  db.prepare("INSERT INTO categories(name) VALUES (?)").run("Atasan");
  db.prepare("INSERT INTO categories(name) VALUES (?)").run("Bawahan");
  db.prepare("INSERT INTO categories(name) VALUES (?)").run("Dress");
}
const snap = process.env.MIDTRANS_SERVER_KEY
  ? new midtransClient.Snap({
      isProduction: process.env.MIDTRANS_IS_PRODUCTION === "true",
      serverKey: process.env.MIDTRANS_SERVER_KEY,
      clientKey: process.env.MIDTRANS_CLIENT_KEY
    }) : null;

const admin = (req, res, next) => {
  if (!process.env.ADMIN_KEY || req.headers["x-admin-key"] !== process.env.ADMIN_KEY)
    return res.status(401).json({ error: "Admin key tidak valid." });
  next();
};
const cleanExpired = () => {
  db.prepare("UPDATE orders SET status='expired' WHERE status='pending' AND expires_at < ?").run(Date.now());
  db.prepare("UPDATE products SET status='available' WHERE status='reserved' AND id IN (SELECT json_each.value FROM orders, json_each(orders.items_json) WHERE orders.status='expired')").run();
};
app.get("/api/store", (req,res) => {
  cleanExpired();
  res.json({
    categories: db.prepare("SELECT * FROM categories ORDER BY id").all(),
    products: db.prepare("SELECT p.*, c.name category FROM products p LEFT JOIN categories c ON c.id=p.category_id ORDER BY p.id DESC").all()
  });
});
app.post("/api/orders", async (req,res) => {
  cleanExpired();
  if (!snap) return res.status(503).json({error:"Pembayaran belum diaktifkan. Admin perlu mengisi kredensial Midtrans di hosting."});
  const {buyer_name, phone, address, product_id} = req.body || {};
  if (!buyer_name || !phone || !address || !product_id) return res.status(400).json({error:"Lengkapi nama, nomor HP, alamat, dan produk."});
  const product = db.prepare("SELECT * FROM products WHERE id=? AND status='available'").get(product_id);
  if (!product) return res.status(409).json({error:"Produk sudah dipesan atau SOLD OUT."});
  const orderId = "GUMI-" + Date.now() + "-" + crypto.randomBytes(3).toString("hex");
  const expiresAt = Date.now() + 15*60*1000;
  const tx = db.transaction(() => {
    db.prepare("UPDATE products SET status='reserved' WHERE id=? AND status='available'").run(product.id);
    db.prepare(`INSERT INTO orders(id,buyer_name,phone,address,items_json,total,status,expires_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(orderId,buyer_name,phone,address,JSON.stringify([product.id]),product.price,"pending",expiresAt);
  });
  tx();
  try {
    const payment = await snap.createTransaction({
      transaction_details: {order_id: orderId, gross_amount: product.price},
      item_details: [{id:String(product.id), price:product.price, quantity:1, name:product.name}],
      customer_details: {first_name:buyer_name, phone, shipping_address:{address}},
      callbacks: {finish: `${process.env.BASE_URL}/invoice.html?order=${orderId}`}
    });
    db.prepare("UPDATE orders SET snap_token=? WHERE id=?").run(payment.token,orderId);
    res.json({order_id:orderId, token:payment.token, redirect_url:payment.redirect_url, expires_at:expiresAt});
  } catch(e) {
    db.prepare("UPDATE orders SET status='failed' WHERE id=?").run(orderId);
    db.prepare("UPDATE products SET status='available' WHERE id=?").run(product.id);
    res.status(500).json({error:"Gagal membuat pembayaran. Periksa konfigurasi Midtrans."});
  }
});
app.get("/api/orders/:id", (req,res) => {
  cleanExpired();
  const order = db.prepare("SELECT id,buyer_name,total,status,expires_at FROM orders WHERE id=?").get(req.params.id);
  if (!order) return res.status(404).json({error:"Pesanan tidak ditemukan."});
  res.json(order);
});
app.post("/api/midtrans/notification", async (req,res) => {
  if (!snap) return res.sendStatus(503);
  try {
    const status = await snap.transaction.notification(req.body);
    const orderId = status.order_id;
    const order = db.prepare("SELECT * FROM orders WHERE id=?").get(orderId);
    if (!order) return res.sendStatus(404);
    const paid = status.transaction_status === "settlement" ||
      (status.transaction_status === "capture" && status.fraud_status === "accept");
    if (paid) {
      db.prepare("UPDATE orders SET status='paid' WHERE id=?").run(orderId);
      db.prepare("UPDATE products SET status='sold' WHERE id IN (SELECT value FROM json_each(?))").run(order.items_json);
    } else if (["expire","cancel","deny"].includes(status.transaction_status)) {
      db.prepare("UPDATE orders SET status=? WHERE id=?").run(status.transaction_status,orderId);
      db.prepare("UPDATE products SET status='available' WHERE id IN (SELECT value FROM json_each(?))").run(order.items_json);
    }
    res.sendStatus(200);
  } catch(e) { res.sendStatus(400); }
});
app.get("/api/admin/data", admin, (req,res) => res.json({
 categories:db.prepare("SELECT * FROM categories ORDER BY id").all(),
 products:db.prepare("SELECT * FROM products ORDER BY id DESC").all()
}));
app.post("/api/admin/categories", admin, (req,res) => {
  if (!req.body.name) return res.status(400).json({error:"Nama kategori wajib."});
  try { const info=db.prepare("INSERT INTO categories(name) VALUES (?)").run(req.body.name.trim()); res.json({id:info.lastInsertRowid}); }
  catch(e){res.status(400).json({error:"Kategori sudah ada atau tidak valid."});}
});
app.put("/api/admin/categories/:id", admin, (req,res) => {
  db.prepare("UPDATE categories SET name=? WHERE id=?").run(String(req.body.name||"").trim(),req.params.id); res.json({ok:true});
});
app.delete("/api/admin/categories/:id", admin, (req,res) => {
  db.prepare("UPDATE products SET category_id=NULL WHERE category_id=?").run(req.params.id);
  db.prepare("DELETE FROM categories WHERE id=?").run(req.params.id); res.json({ok:true});
});
app.post("/api/admin/products", admin, (req,res) => {
  const {name,description="",price,image="",category_id=null,status="available"}=req.body||{};
  if (!name || !Number.isInteger(Number(price)) || Number(price)<1) return res.status(400).json({error:"Nama dan harga wajib diisi."});
  const info=db.prepare("INSERT INTO products(name,description,price,image,category_id,status) VALUES(?,?,?,?,?,?)")
    .run(name,description,Number(price),image,category_id,status);
  res.json({id:info.lastInsertRowid});
});
app.put("/api/admin/products/:id", admin, (req,res) => {
  const {name,description="",price,image="",category_id=null,status="available"}=req.body||{};
  db.prepare("UPDATE products SET name=?,description=?,price=?,image=?,category_id=?,status=? WHERE id=?")
    .run(name,description,Number(price),image,category_id,status,req.params.id); res.json({ok:true});
});
app.delete("/api/admin/products/:id", admin, (req,res) => {
  db.prepare("DELETE FROM products WHERE id=?").run(req.params.id); res.json({ok:true});
});
app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
const port=process.env.PORT||3000;
app.listen(port,()=>console.log(`GUMI STORE running on ${port}`));
