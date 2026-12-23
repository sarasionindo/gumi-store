
require("dotenv").config();

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");
const midtransClient = require("midtrans-client");

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY;
const MIDTRANS_SERVER_KEY = process.env.MIDTRANS_SERVER_KEY;

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
);

const snap = new midtransClient.Snap({
  isProduction: process.env.MIDTRANS_IS_PRODUCTION === "true",
  serverKey: MIDTRANS_SERVER_KEY,
  clientKey: process.env.MIDTRANS_CLIENT_KEY
});

function rupiahNumber(value) {
  return Number(value);
}

function adminOnly(req, res, next) {
  if (!ADMIN_KEY || req.headers["x-admin-key"] !== ADMIN_KEY) {
    return res.status(401).json({ error: "Admin key salah." });
  }
  next();
}

function fail(res, error, status = 400) {
  console.error(error);
  return res.status(status).json({
    error: error.message || "Terjadi kesalahan."
  });
}

async function expireOrders() {
  const { error } = await supabase.rpc("expire_pending_orders");
  if (error) console.error("Expire error:", error.message);
}

async function releaseOrder(orderId, paymentStatus) {
  const { data: order, error } = await supabase
    .from("orders")
    .select("id,payment_status")
    .eq("id", orderId)
    .maybeSingle();

  if (error || !order || order.payment_status !== "pending") return;

  const { error: updateError } = await supabase
    .from("orders")
    .update({
      payment_status: paymentStatus,
      order_status: "cancelled",
      updated_at: new Date().toISOString()
    })
    .eq("id", orderId)
    .eq("payment_status", "pending");

  if (updateError) throw updateError;

  const { data: items } = await supabase
    .from("order_items")
    .select("product_id")
    .eq("order_id", orderId);

  for (const item of items || []) {
    const { data: otherOrders } = await supabase
      .from("order_items")
      .select("order_id,orders!inner(payment_status,expires_at)")
      .eq("product_id", item.product_id)
      .eq("orders.payment_status", "pending")
      .gt("orders.expires_at", new Date().toISOString());

    if (!otherOrders || otherOrders.length === 0) {
      await supabase
        .from("products")
        .update({
          status: "available",
          updated_at: new Date().toISOString()
        })
        .eq("id", item.product_id)
        .eq("status", "reserved");
    }
  }
}

// Toko
app.get("/api/store", async (req, res) => {
  try {
    await expireOrders();

    const { data: categories, error: catError } = await supabase
      .from("categories")
      .select("*")
      .order("name");

    if (catError) throw catError;

    const { data: products, error: productError } = await supabase
      .from("products")
      .select("*")
      .neq("status", "hidden")
      .order("created_at", { ascending: false });

    if (productError) throw productError;

    const mapped = (products || []).map(p => ({
      ...p,
      image: p.image_url || "",
      category: categories.find(c => c.id === p.category_id)?.name || ""
    }));

    res.json({ categories: categories || [], products: mapped });
  } catch (e) {
    fail(res, e, 500);
  }
});

// Membuat pesanan dan reservasi 15 menit
app.post("/api/orders", async (req, res) => {
  let reservedOrder = null;

  try {
    await expireOrders();

    const { buyer_name, phone, address, product_id } = req.body;

    if (!buyer_name || !phone || !address || !product_id) {
      return res.status(400).json({ error: "Lengkapi semua data checkout." });
    }

    const { data, error } = await supabase.rpc("reserve_product_order", {
      p_product_id: product_id,
      p_customer_name: buyer_name,
      p_customer_phone: phone,
      p_shipping_address: address
    });

    if (error) throw error;

    reservedOrder = Array.isArray(data) ? data[0] : data;

    if (!reservedOrder) throw new Error("Gagal membuat pesanan.");

    const invoice = reservedOrder.invoice_number;

    await supabase
      .from("orders")
      .update({ midtrans_order_id: invoice })
      .eq("id", reservedOrder.order_id);

    const transaction = await snap.createTransaction({
      transaction_details: {
        order_id: invoice,
        gross_amount: rupiahNumber(reservedOrder.total_amount)
      },
      customer_details: {
        first_name: buyer_name,
        phone: phone,
        shipping_address: {
          address: address
        }
      },
      expiry: {
        unit: "minutes",
        duration: 15
      }
    });

    res.json({
      order_id: reservedOrder.order_id,
      invoice_number: invoice,
      token: transaction.token,
      redirect_url: transaction.redirect_url,
      expires_at: new Date(reservedOrder.expires_at).getTime()
    });
  } catch (e) {
    if (reservedOrder?.order_id) {
      try {
        await releaseOrder(reservedOrder.order_id, "failed");
      } catch (releaseError) {
        console.error("Release error:", releaseError);
      }
    }
    fail(res, e);
  }
});


 // Detail invoice
app.get("/api/orders/:id", async (req, res) => {
  try {
    await expireOrders();

    const { data, error } = await supabase
      .from("orders")
      .select("*")
      .eq("id", req.params.id)
      .maybeSingle();

    if (error) throw error;
    if (!data) {
      return res.status(404).json({
        error: "Invoice tidak ditemukan."
      });
    }

    res.json({
      id: data.id,
      invoice_number: data.invoice_number,
      customer_name: data.customer_name,
      customer_phone: data.customer_phone,
      shipping_address: data.shipping_address,
      total_amount: Number(data.total_amount),
      payment_status: data.payment_status,
      order_status: data.order_status,
      expires_at: data.expires_at
        ? new Date(data.expires_at).getTime()
        : null
    });
  } catch (e) {
    fail(res, e, 500);
  }
});


// Notifikasi pembayaran Midtrans
app.post("/api/midtrans/notification", async (req, res) => {
  try {
    const body = req.body;

    const rawSignature = [
      body.order_id,
      body.status_code,
      body.gross_amount,
      MIDTRANS_SERVER_KEY
    ].join("");

    const expected = crypto
      .createHash("sha512")
      .update(rawSignature)
      .digest("hex");

    const received = String(body.signature_key || "");

    if (
      !MIDTRANS_SERVER_KEY ||
      received.length !== expected.length ||
      !crypto.timingSafeEqual(
        Buffer.from(received),
        Buffer.from(expected)
      )
    ) {
      return res.status(403).json({ error: "Signature tidak valid." });
    }

    const { data: order, error } = await supabase
      .from("orders")
      .select("*")
      .eq("invoice_number", body.order_id)
      .maybeSingle();

    if (error) throw error;
    if (!order) return res.status(404).json({ error: "Pesanan tidak ditemukan." });

    const transactionStatus = body.transaction_status;
    const fraudStatus = body.fraud_status;

    if (
      transactionStatus === "settlement" ||
      (transactionStatus === "capture" && fraudStatus === "accept")
    ) {
      const { error: paidError } = await supabase.rpc("mark_order_paid", {
        p_order_id: order.id,
        p_midtrans_order_id: body.order_id
      });

      if (paidError) throw paidError;

      await supabase.from("payments").insert({
        order_id: order.id,
        provider: "midtrans",
        transaction_id: body.transaction_id || null,
        transaction_status: transactionStatus,
        payment_type: body.payment_type || null,
        gross_amount: Number(body.gross_amount)
      });
    } else if (
      ["expire", "cancel", "deny"].includes(transactionStatus)
    ) {
      await releaseOrder(
        order.id,
        transactionStatus === "expire" ? "expired" :
        transactionStatus === "cancel" ? "cancelled" : "failed"
      );
    }

    res.json({ received: true });
  } catch (e) {
    fail(res, e, 500);
  }
});

// Admin
app.get("/api/admin/data", adminOnly, async (req, res) => {
  try {
    const { data: categories, error: catError } = await supabase
      .from("categories").select("*").order("name");
    if (catError) throw catError;

    const { data: products, error: productError } = await supabase
      .from("products").select("*").order("created_at", { ascending: false });
    if (productError) throw productError;

    res.json({
      categories: categories || [],
      products: (products || []).map(p => ({
        ...p,
        image: p.image_url || ""
      }))
    });
  } catch (e) {
    fail(res, e, 500);
  }
});

app.post("/api/admin/categories", adminOnly, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("categories")
      .insert({ name: req.body.name })
      .select().single();
    if (error) throw error;
    res.json(data);
  } catch (e) {
    fail(res, e);
  }
});

app.put("/api/admin/categories/:id", adminOnly, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("categories")
      .update({ name: req.body.name })
      .eq("id", req.params.id)
      .select().single();
    if (error) throw error;
    res.json(data);
  } catch (e) {
    fail(res, e);
  }
});

app.delete("/api/admin/categories/:id", adminOnly, async (req, res) => {
  try {
    const { error } = await supabase
      .from("categories").delete().eq("id", req.params.id);
    if (error) throw error;
    res.json({ success: true });
  } catch (e) {
    fail(res, e);
  }
});


// Tambah produk
app.post("/api/admin/products", adminOnly, async (req, res) => {
  try {
    const {
      name,
      description,
      price,
      image_url,
      stock,
      category_id,
      status
    } = req.body;

    if (!name || !Number.isFinite(Number(price)) || Number(price) <= 0) {
      return res.status(400).json({
        error: "Nama dan harga produk wajib diisi dengan benar."
      });
    }

    const allowedStatuses = [
      "available", "sold_out", "hidden"
    ];

    const productStatus = status || "available";

    if (!allowedStatuses.includes(productStatus)) {
      return res.status(400).json({
        error: "Status produk tidak valid."
      });
    }

    const productStock = Math.max(0, Number(stock ?? 1));

    const { data, error } = await supabase
      .from("products")
      .insert({
        name,
        description: description || "",
        price: Number(price),
        image_url: image_url || "",
        category_id: category_id || null,
        stock: productStatus === "sold_out" ? 0 : productStock,
        status: productStatus
      })
      .select()
      .single();

    if (error) throw error;

    res.json(data);
  } catch (e) {
    fail(res, e);
  }
});

// Edit produk
app.patch("/api/admin/products/:id", adminOnly, async (req, res) => {
  try {
    const p = req.body;
    const update = {};

    if (p.name !== undefined) update.name = p.name;
    if (p.description !== undefined) update.description = p.description;
    if (p.price !== undefined) {
      if (!Number.isFinite(Number(p.price)) || Number(p.price) <= 0) {
        return res.status(400).json({ error: "Harga tidak valid." });
      }
      update.price = Number(p.price);
    }

    if (p.image_url !== undefined) update.image_url = p.image_url;
    if (p.category_id !== undefined) update.category_id = p.category_id;

    if (p.stock !== undefined) {
      const stock = Number(p.stock);
      if (!Number.isInteger(stock) || stock < 0) {
        return res.status(400).json({ error: "Stok tidak valid." });
      }
      update.stock = stock;
    }

    if (p.status !== undefined) {
      const allowedStatuses = [
        "available", "sold_out", "hidden"
      ];

      if (!allowedStatuses.includes(p.status)) {
        return res.status(400).json({ error: "Status tidak valid." });
      }

      update.status = p.status;

      if (p.status === "sold_out") update.stock = 0;
    }

    update.updated_at = new Date().toISOString();

    const { data, error } = await supabase
      .from("products")
      .update(update)
      .eq("id", req.params.id)
      .select()
      .single();

    if (error) throw error;

    res.json(data);
  } catch (e) {
    fail(res, e);
  }
});

app.delete("/api/admin/products/:id", adminOnly, async (req, res) => {
  try {
    const { error } = await supabase
      .from("products").delete().eq("id", req.params.id);
    if (error) throw error;
    res.json({ success: true });
  } catch (e) {
    fail(res, e);
  }
});

// Cek konfigurasi sebelum server berjalan
if (
  !process.env.SUPABASE_URL ||
  !(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY) ||
  !ADMIN_KEY ||
  !MIDTRANS_SERVER_KEY ||
  !process.env.MIDTRANS_CLIENT_KEY
) {
  console.error("Konfigurasi Environment Variables belum lengkap.");
  process.exit(1);
}

app.listen(PORT, () => {
  console.log(`GUMI STORE berjalan di port ${PORT}`);
});
