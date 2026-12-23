
require("dotenv").config();

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");
const midtransClient = require("midtrans-client");

const app = express();

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;

const ADMIN_KEY = process.env.ADMIN_KEY;
const MIDTRANS_SERVER_KEY = process.env.MIDTRANS_SERVER_KEY;
const MIDTRANS_CLIENT_KEY = process.env.MIDTRANS_CLIENT_KEY;

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SECRET_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;

// Pastikan konfigurasi tersedia
if (
  !SUPABASE_URL ||
  !SUPABASE_SECRET_KEY ||
  !ADMIN_KEY ||
  !MIDTRANS_SERVER_KEY ||
  !MIDTRANS_CLIENT_KEY
) {
  console.error("Environment Variables belum lengkap.");
  process.exit(1);
}

const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_SECRET_KEY
);

const snap = new midtransClient.Snap({
  isProduction: process.env.MIDTRANS_IS_PRODUCTION === "true",
  serverKey: MIDTRANS_SERVER_KEY,
  clientKey: MIDTRANS_CLIENT_KEY
});

// ==============================
// UTILITAS
// ==============================

function fail(res, error, status = 400) {
  console.error(error);

  return res.status(status).json({
    error: error.message || "Terjadi kesalahan."
  });
}

function adminOnly(req, res, next) {
  if (
    !ADMIN_KEY ||
    req.headers["x-admin-key"] !== ADMIN_KEY
  ) {
    return res.status(401).json({
      error: "Admin key salah."
    });
  }

  next();
}

function validPrice(value) {
  const price = Number(value);

  return Number.isSafeInteger(price) && price > 0;
}

function validStock(value) {
  const stock = Number(value);

  return Number.isSafeInteger(stock) && stock >= 0;
}

// ==============================
// KEDALUWARSA PESANAN
// ==============================

async function expireOrders() {
  const { error } = await supabase.rpc(
    "expire_pending_orders"
  );

  if (error) {
    console.error("Expire order error:", error.message);
  }
}

// Membatalkan pesanan dan melepas reservasi produk
async function releaseOrder(orderId, paymentStatus) {
  const allowedStatuses = [
    "failed",
    "expired",
    "cancelled"
  ];

  if (!allowedStatuses.includes(paymentStatus)) {
    throw new Error("Status pembatalan tidak valid.");
  }

  const { data: order, error } = await supabase
    .from("orders")
    .select("id,payment_status")
    .eq("id", orderId)
    .maybeSingle();

  if (error) throw error;
  if (!order || order.payment_status !== "pending") return;

  const { data: updatedOrder, error: updateError } =
    await supabase
      .from("orders")
      .update({
        payment_status: paymentStatus,
        order_status: "cancelled",
        updated_at: new Date().toISOString()
      })
      .eq("id", orderId)
      .eq("payment_status", "pending")
      .select("id")
      .maybeSingle();

  if (updateError) throw updateError;

  // Jangan melepas stok kalau pesanan sudah berubah status
  if (!updatedOrder) return;

  const { data: items, error: itemError } = await supabase
    .from("order_items")
    .select("product_id")
    .eq("order_id", orderId);

  if (itemError) throw itemError;

  for (const item of items || []) {
    const { data: otherOrders, error: otherError } =
      await supabase
        .from("order_items")
        .select("order_id,orders!inner(payment_status,expires_at)")
        .eq("product_id", item.product_id)
        .eq("orders.payment_status", "pending")
        .gt("orders.expires_at", new Date().toISOString());

    if (otherError) throw otherError;

    if (!otherOrders || otherOrders.length === 0) {
      const { error: productError } = await supabase
        .from("products")
        .update({
          status: "available",
          updated_at: new Date().toISOString()
        })
        .eq("id", item.product_id)
        .eq("status", "reserved");

      if (productError) throw productError;
    }
  }
}

// ==============================
// HALAMAN TOKO
// ==============================

app.get("/api/store", async (req, res) => {
  try {
    await expireOrders();

    const { data: categories, error: catError } =
      await supabase
        .from("categories")
        .select("*")
        .order("name");

    if (catError) throw catError;

    const { data: products, error: productError } =
      await supabase
        .from("products")
        .select("*")
        .neq("status", "hidden")
        .order("created_at", { ascending: false });

    if (productError) throw productError;

    const mappedProducts = (products || []).map(p => ({
      ...p,
      image: p.image_url || "",
      category:
        categories.find(c => c.id === p.category_id)?.name || ""
    }));

    res.json({
      categories: categories || [],
      products: mappedProducts
    });
  } catch (error) {
    fail(res, error, 500);
  }
});

// ==============================
// CHECKOUT DAN PEMBUATAN PESANAN
// ==============================

app.post("/api/orders", async (req, res) => {
  let reservedOrder = null;

  try {
    await expireOrders();

    const {
      buyer_name,
      phone,
      address,
      product_id
    } = req.body;

    if (
      !buyer_name ||
      !phone ||
      !address ||
      !product_id
    ) {
      return res.status(400).json({
        error: "Lengkapi semua data checkout."
      });
    }

    // Reservasi stok dilakukan oleh fungsi SQL
    const { data, error } = await supabase.rpc(
      "reserve_product_order",
      {
        p_product_id: product_id,
        p_customer_name: String(buyer_name).trim(),
        p_customer_phone: String(phone).trim(),
        p_shipping_address: String(address).trim()
      }
    );

    if (error) throw error;

    reservedOrder = Array.isArray(data) ? data[0] : data;

    if (!reservedOrder) {
      throw new Error("Gagal membuat pesanan.");
    }

    const orderId = reservedOrder.order_id;
    const invoice = reservedOrder.invoice_number;
    const amount = Number(reservedOrder.total_amount);

    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new Error("Nominal pesanan tidak valid.");
    }

    // Simpan nomor pesanan Midtrans
    const { error: updateError } = await supabase
      .from("orders")
      .update({
        midtrans_order_id: invoice
      })
      .eq("id", orderId);

    if (updateError) throw updateError;

    // Membuat transaksi pembayaran
    const transaction = await snap.createTransaction({
      transaction_details: {
        order_id: invoice,
        gross_amount: amount
      },

      customer_details: {
        first_name: String(buyer_name).trim(),
        phone: String(phone).trim(),
        shipping_address: {
          address: String(address).trim()
        }
      },

      expiry: {
        unit: "minutes",
        duration: 15
      }
    });

    res.json({
      order_id: orderId,
      invoice_number: invoice,
      token: transaction.token,
      redirect_url: transaction.redirect_url,
      expires_at: new Date(
        reservedOrder.expires_at
      ).getTime()
    });

  } catch (error) {
    if (reservedOrder?.order_id) {
      try {
        await releaseOrder(
          reservedOrder.order_id,
          "failed"
        );
      } catch (releaseError) {
        console.error(
          "Gagal melepas reservasi:",
          releaseError
        );
      }
    }

    fail(res, error);
  }
});

// ==============================
// DETAIL INVOICE
// ==============================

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

  } catch (error) {
    fail(res, error, 500);
  }
});

// ==============================
// NOTIFIKASI PEMBAYARAN MIDTRANS
// ==============================

app.post("/api/midtrans/notification", async (req, res) => {
  try {
    const body = req.body;

    if (
      !body.order_id ||
      !body.status_code ||
      !body.gross_amount ||
      !body.signature_key
    ) {
      return res.status(400).json({
        error: "Data notifikasi tidak lengkap."
      });
    }

    // Verifikasi signature Midtrans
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

    const received = String(body.signature_key);

    if (
      !/^[a-f0-9]{128}$/i.test(received) ||
      received.length !== expected.length ||
      !crypto.timingSafeEqual(
        Buffer.from(received, "hex"),
        Buffer.from(expected, "hex")
      )
    ) {
      return res.status(403).json({
        error: "Signature tidak valid."
      });
    }

    // Cari pesanan berdasarkan nomor invoice
    const { data: order, error } = await supabase
      .from("orders")
      .select("*")
      .eq("invoice_number", body.order_id)
      .maybeSingle();

    if (error) throw error;

    if (!order) {
      return res.status(404).json({
        error: "Pesanan tidak ditemukan."
      });
    }

    // Validasi nominal pembayaran
    const paidAmount = Number(body.gross_amount);
    const expectedAmount = Number(order.total_amount);

    if (
      !Number.isSafeInteger(paidAmount) ||
      !Number.isSafeInteger(expectedAmount) ||
      paidAmount !== expectedAmount
    ) {
      console.error("Nominal pembayaran tidak cocok:", {
        invoice: order.invoice_number,
        paidAmount,
        expectedAmount
      });

      return res.status(400).json({
        error: "Nominal pembayaran tidak sesuai."
      });
    }

    const transactionStatus = body.transaction_status;
    const fraudStatus = body.fraud_status;

    const isPaid =
      transactionStatus === "settlement" ||
      (
        transactionStatus === "capture" &&
        fraudStatus === "accept"
      );

    if (isPaid) {
      // Hindari memproses pembayaran dua kali
      if (order.payment_status === "paid") {
        return res.json({
          received: true,
          already_paid: true
        });
      }

      // Pembayaran setelah pesanan kedaluwarsa
      // perlu diperiksa secara manual
      if (order.payment_status !== "pending") {
        console.error(
          "Pembayaran diterima untuk pesanan non-pending:",
          order.invoice_number
        );

        return res.json({
          received: true,
          review_required: true
        });
      }

      const { error: paidError } = await supabase.rpc(
        "mark_order_paid",
        {
          p_order_id: order.id,
          p_midtrans_order_id: body.order_id
        }
      );

      if (paidError) throw paidError;

      // Simpan catatan pembayaran
      const transactionId = body.transaction_id || null;

      if (transactionId) {
        const { data: existingPayment, error: checkError } =
          await supabase
            .from("payments")
            .select("id")
            .eq("transaction_id", transactionId)
            .maybeSingle();

        if (checkError) throw checkError;

        if (!existingPayment) {
          const { error: paymentError } = await supabase
            .from("payments")
            .insert({
              order_id: order.id,
              provider: "midtrans",
              transaction_id: transactionId,
              transaction_status: transactionStatus,
              payment_type: body.payment_type || null,
              gross_amount: paidAmount
            });

          if (paymentError) throw paymentError;
        }
      }

    } else if (
      ["expire", "cancel", "deny"].includes(transactionStatus)
    ) {
      const statusMap = {
        expire: "expired",
        cancel: "cancelled",
        deny: "failed"
      };

      await releaseOrder(
        order.id,
        statusMap[transactionStatus]
      );
    }

    res.json({
      received: true
    });

  } catch (error) {
    fail(res, error, 500);
  }
});

// ==============================
// ADMIN: DATA DASHBOARD
// ==============================

app.get("/api/admin/data", adminOnly, async (req, res) => {
  try {
    const { data: categories, error: catError } =
      await supabase
        .from("categories")
        .select("*")
        .order("name");

    if (catError) throw catError;

    const { data: products, error: productError } =
      await supabase
        .from("products")
        .select("*")
        .order("created_at", { ascending: false });

    if (productError) throw productError;

    res.json({
      categories: categories || [],
      products: (products || []).map(p => ({
        ...p,
        image: p.image_url || ""
      }))
    });

  } catch (error) {
    fail(res, error, 500);
  }
});

// ==============================
// ADMIN: KATEGORI
// ==============================

app.post("/api/admin/categories", adminOnly, async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();

    if (!name) {
      return res.status(400).json({
        error: "Nama kategori wajib diisi."
      });
    }

    const { data, error } = await supabase
      .from("categories")
      .insert({ name })
      .select()
      .single();

    if (error) throw error;

    res.json(data);

  } catch (error) {
    fail(res, error);
  }
});

app.put("/api/admin/categories/:id", adminOnly, async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();

    if (!name) {
      return res.status(400).json({
        error: "Nama kategori wajib diisi."
      });
    }

    const { data, error } = await supabase
      .from("categories")
      .update({ name })
      .eq("id", req.params.id)
      .select()
      .single();

    if (error) throw error;

    res.json(data);

  } catch (error) {
    fail(res, error);
  }
});

app.delete("/api/admin/categories/:id", adminOnly, async (req, res) => {
  try {
    const { error } = await supabase
      .from("categories")
      .delete()
      .eq("id", req.params.id);

    if (error) throw error;

    res.json({ success: true });

  } catch (error) {
    fail(res, error);
  }
});

// ==============================
// ADMIN: TAMBAH PRODUK
// ==============================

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

    const productName = String(name || "").trim();

    if (!productName || !validPrice(price)) {
      return res.status(400).json({
        error: "Nama dan harga produk wajib diisi dengan benar."
      });
    }

    const productStatus = status || "available";

    if (
      !["available", "sold_out", "hidden"].includes(productStatus)
    ) {
      return res.status(400).json({
        error: "Status produk tidak valid."
      });
    }

    const productStock = stock === undefined ? 1 : Number(stock);

    if (!validStock(productStock)) {
      return res.status(400).json({
        error: "Stok harus berupa angka bulat minimal 0."
      });
    }

    if (productStatus === "available" && productStock < 1) {
      return res.status(400).json({
        error: "Produk tersedia harus memiliki stok minimal 1."
      });
    }

    const finalStock =
      productStatus === "sold_out" ? 0 : productStock;

    const { data, error } = await supabase
      .from("products")
      .insert({
        name: productName,
        description: description || "",
        price: Number(price),
        image_url: image_url || "",
        category_id: category_id || null,
        stock: finalStock,
        status: productStatus
      })
      .select()
      .single();

    if (error) throw error;

    res.json(data);

  } catch (error) {
    fail(res, error);
  }
});

// ==============================
// ADMIN: EDIT PRODUK
// ==============================

app.patch("/api/admin/products/:id", adminOnly, async (req, res) => {
  try {
    const p = req.body;
    const update = {};

    if (p.name !== undefined) {
      const name = String(p.name).trim();

      if (!name) {
        return res.status(400).json({
          error: "Nama produk tidak boleh kosong."
        });
      }

      update.name = name;
    }

    if (p.description !== undefined) {
      update.description = p.description;
    }

    if (p.price !== undefined) {
      if (!validPrice(p.price)) {
        return res.status(400).json({
          error: "Harga harus berupa angka bulat lebih dari 0."
        });
      }

      update.price = Number(p.price);
    }

    if (p.image_url !== undefined) {
      update.image_url = p.image_url;
    }

    if (p.category_id !== undefined) {
      update.category_id = p.category_id || null;
    }

    if (p.stock !== undefined) {
      if (!validStock(p.stock)) {
        return res.status(400).json({
          error: "Stok tidak valid."
        });
      }

      update.stock = Number(p.stock);
    }

    if (p.status !== undefined) {
      if (
        !["available", "sold_out", "hidden"].includes(p.status)
      ) {
        return res.status(400).json({
          error: "Status produk tidak valid."
        });
      }

      update.status = p.status;

      if (p.status === "sold_out") {
        update.stock = 0;
      }
    }

    // Status tersedia harus punya stok
    const { data: currentProduct, error: currentError } =
      await supabase
        .from("products")
        .select("stock,status")
        .eq("id", req.params.id)
        .maybeSingle();

    if (currentError) throw currentError;

    if (!currentProduct) {
      return res.status(404).json({
        error: "Produk tidak ditemukan."
      });
    }

    const finalStatus = update.status || currentProduct.status;
    const finalStock =
      update.stock !== undefined
        ? update.stock
        : currentProduct.stock;

    if (finalStatus === "available" && finalStock < 1) {
      return res.status(400).json({
        error: "Produk tersedia harus memiliki stok minimal 1."
      });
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

  } catch (error) {
    fail(res, error);
  }
});

// ==============================
// ADMIN: HAPUS PRODUK
// ==============================

app.delete("/api/admin/products/:id", adminOnly, async (req, res) => {
  try {
    const { error } = await supabase
      .from("products")
      .delete()
      .eq("id", req.params.id);

    if (error) throw error;

    res.json({
      success: true
    });

  } catch (error) {
    fail(res, error);
  }
});

// ==============================
// JALANKAN SERVER
// ==============================

app.listen(PORT, () => {
  console.log(`GUMI STORE berjalan di port ${PORT}`);
});
