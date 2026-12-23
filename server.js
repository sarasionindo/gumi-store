
require("dotenv").config();

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");
const midtransClient = require("midtrans-client");

const app = express();

app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));

// ==============================
// SECURITY HEADERS
// ==============================

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()"
  );
  next();
});

app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;

const ADMIN_KEY = process.env.ADMIN_KEY;
const MIDTRANS_SERVER_KEY = process.env.MIDTRANS_SERVER_KEY;
const MIDTRANS_CLIENT_KEY = process.env.MIDTRANS_CLIENT_KEY;

const SUPABASE_URL = process.env.SUPABASE_URL;

const SUPABASE_SECRET_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;

const APP_BASE_URL = (process.env.APP_BASE_URL || "")
  .trim()
  .replace(/\/+$/, "");

const IS_PRODUCTION =
  process.env.MIDTRANS_IS_PRODUCTION === "true";

// ==============================
// VALIDASI ENVIRONMENT
// ==============================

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

if (ADMIN_KEY.length < 24) {
  console.error("ADMIN_KEY harus minimal 24 karakter.");
  process.exit(1);
}

if (APP_BASE_URL) {
  try {
    const url = new URL(APP_BASE_URL);

    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    ) {
      throw new Error("APP_BASE_URL tidak valid.");
    }

    if (IS_PRODUCTION && url.protocol !== "https:") {
      throw new Error(
        "APP_BASE_URL wajib menggunakan HTTPS di production."
      );
    }
  } catch (error) {
    console.error("APP_BASE_URL tidak valid:", error.message);
    process.exit(1);
  }
}

// ==============================
// KONEKSI
// ==============================

const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_SECRET_KEY,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    }
  }
);

const snap = new midtransClient.Snap({
  isProduction: IS_PRODUCTION,
  serverKey: MIDTRANS_SERVER_KEY,
  clientKey: MIDTRANS_CLIENT_KEY
});

// ==============================
// UTILITAS
// ==============================

function fail(res, error, status = 500) {
  console.error(error);

  return res.status(status).json({
    error:
      status >= 500
        ? "Terjadi kesalahan pada server. Silakan coba lagi."
        : error.message || "Permintaan tidak valid."
  });
}

function safeEqual(a, b) {
  if (
    typeof a !== "string" ||
    typeof b !== "string"
  ) {
    return false;
  }

  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);

  if (bufferA.length !== bufferB.length) {
    return false;
  }

  return crypto.timingSafeEqual(bufferA, bufferB);
}

function adminOnly(req, res, next) {
  const suppliedKey = req.headers["x-admin-key"];

  if (!safeEqual(suppliedKey, ADMIN_KEY)) {
    return res.status(401).json({
      error: "Admin key salah."
    });
  }

  next();
}

function validPrice(value) {
  const price = Number(value);

  return (
    Number.isSafeInteger(price) &&
    price > 0
  );
}

function validStock(value) {
  const stock = Number(value);

  return (
    Number.isSafeInteger(stock) &&
    stock >= 0
  );
}

function cleanText(value, maxLength = 500) {
  return String(value || "")
    .trim()
    .slice(0, maxLength);
}

function validPhone(value) {
  const phone = String(value || "")
    .replace(/[\s-]/g, "");

  return /^\+?[0-9]{8,16}$/.test(phone);
}

function validId(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    String(value || "")
  );
}

function safeDate(value) {
  if (!value) return null;

  const timestamp = Date.parse(value);

  return Number.isFinite(timestamp)
    ? timestamp
    : null;
}

function validImageUrl(value) {
  const imageUrl = cleanText(value, 2000);

  if (!imageUrl) return true;

  try {
    const url = new URL(imageUrl);

    return (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

// ==============================
// TOKEN KEAMANAN INVOICE
// ==============================

function createInvoiceToken() {
  return crypto.randomBytes(32).toString("hex");
}

function hashInvoiceToken(token) {
  return crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");
}

function verifyInvoiceToken(token, storedHash) {
  if (
    typeof token !== "string" ||
    !/^[a-f0-9]{64}$/i.test(token) ||
    typeof storedHash !== "string" ||
    !/^[a-f0-9]{64}$/i.test(storedHash)
  ) {
    return false;
  }

  const suppliedHash = Buffer.from(
    hashInvoiceToken(token),
    "hex"
  );

  const expectedHash = Buffer.from(
    storedHash,
    "hex"
  );

  return crypto.timingSafeEqual(
    suppliedHash,
    expectedHash
  );
}

// ==============================
// KATEGORI
// ==============================

async function categoryExists(categoryId) {
  if (!categoryId) return true;
  if (!validId(categoryId)) return false;

  const { data, error } = await supabase
    .from("categories")
    .select("id")
    .eq("id", categoryId)
    .maybeSingle();

  if (error) throw error;

  return Boolean(data);
}

// ==============================
// STATUS PEMBAYARAN
// ==============================

function paymentStatusRank(status) {
  const ranks = {
    pending: 1,
    deny: 2,
    authorize: 2,
    capture: 3,
    expire: 4,
    cancel: 4,
    failure: 4,
    settlement: 5
  };

  return ranks[status] || 0;
}

// ==============================
// KEDALUWARSA PESANAN
// ==============================

async function expireOrders() {
  const { error } = await supabase.rpc(
    "expire_pending_orders"
  );

  if (error) {
    console.error(
      "Expire order error:",
      error.message
    );
  }
}

async function releaseOrder(orderId, paymentStatus) {
  const allowedStatuses = [
    "failed",
    "expired",
    "cancelled"
  ];

  if (!allowedStatuses.includes(paymentStatus)) {
    throw new Error(
      "Status pembatalan tidak valid."
    );
  }

  const { data, error } = await supabase.rpc(
    "release_order_reservation",
    {
      p_order_id: orderId,
      p_payment_status: paymentStatus
    }
  );

  if (error) throw error;

  return data;
}

// ==============================
// PENCATATAN PEMBAYARAN
// ==============================

async function recordPaymentOnce(order, body, amount) {
  const transactionId = cleanText(
    body.transaction_id,
    200
  );

  if (!transactionId) {
    throw new Error(
      "ID transaksi Midtrans tidak tersedia."
    );
  }

  const newStatus = cleanText(
    body.transaction_status,
    50
  );

  if (!newStatus) {
    throw new Error(
      "Status transaksi tidak tersedia."
    );
  }

  const paymentData = {
    order_id: order.id,
    provider: "midtrans",
    transaction_id: transactionId,
    transaction_status: newStatus,
    payment_type:
      cleanText(body.payment_type, 100) || null,
    gross_amount: amount
  };

  const { data: existing, error: checkError } =
    await supabase
      .from("payments")
      .select("id,order_id,transaction_status")
      .eq("transaction_id", transactionId)
      .maybeSingle();

  if (checkError) throw checkError;

  if (existing) {
    if (existing.order_id !== order.id) {
      throw new Error(
        "ID transaksi digunakan pesanan lain."
      );
    }

    if (
      paymentStatusRank(newStatus) >
      paymentStatusRank(existing.transaction_status)
    ) {
      const { error: updateError } = await supabase
        .from("payments")
        .update({
          transaction_status: newStatus,
          payment_type: paymentData.payment_type,
          gross_amount: amount
        })
        .eq("id", existing.id);

      if (updateError) throw updateError;
    }

    return;
  }

  const { error: insertError } = await supabase
    .from("payments")
    .insert(paymentData);

  if (!insertError) return;

  if (insertError.code === "23505") {
    const { data: duplicate, error: duplicateError } =
      await supabase
        .from("payments")
        .select("id,order_id,transaction_status")
        .eq("transaction_id", transactionId)
        .maybeSingle();

    if (duplicateError) throw duplicateError;

    if (!duplicate || duplicate.order_id !== order.id) {
      throw new Error(
        "Konflik ID transaksi pembayaran."
      );
    }

    if (
      paymentStatusRank(newStatus) >
      paymentStatusRank(duplicate.transaction_status)
    ) {
      const { error: updateError } = await supabase
        .from("payments")
        .update({
          transaction_status: newStatus,
          payment_type: paymentData.payment_type,
          gross_amount: amount
        })
        .eq("id", duplicate.id);

      if (updateError) throw updateError;
    }

    return;
  }

  throw insertError;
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
        .order("created_at", {
          ascending: false
        });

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
    fail(res, error);
  }
});

// ==============================
// CHECKOUT
// ==============================

app.post("/api/orders", async (req, res) => {
  let reservedOrder = null;

  try {
    if (!APP_BASE_URL) {
      return res.status(503).json({
        error:
          "Website belum dikonfigurasi untuk checkout."
      });
    }

    await expireOrders();

    const buyerName = cleanText(
      req.body?.buyer_name,
      100
    );

    const phone = cleanText(
      req.body?.phone,
      30
    );

    const address = cleanText(
      req.body?.address,
      1000
    );

    const productId = req.body?.product_id;

    if (
      !buyerName ||
      !phone ||
      !address ||
      !productId
    ) {
      return res.status(400).json({
        error: "Lengkapi semua data checkout."
      });
    }

    if (!validPhone(phone)) {
      return res.status(400).json({
        error: "Nomor WhatsApp tidak valid."
      });
    }

    if (!validId(productId)) {
      return res.status(400).json({
        error: "Produk tidak valid."
      });
    }

    const invoiceAccessToken = createInvoiceToken();

    const invoiceAccessTokenHash =
      hashInvoiceToken(invoiceAccessToken);

    const { data, error } = await supabase.rpc(
      "reserve_product_order",
      {
        p_product_id: productId,
        p_customer_name: buyerName,
        p_customer_phone: phone,
        p_shipping_address: address
      }
    );

    if (error) throw error;

    reservedOrder = Array.isArray(data)
      ? data[0]
      : data;

    if (!reservedOrder) {
      throw new Error(
        "Gagal membuat pesanan."
      );
    }

    const orderId = reservedOrder.order_id;
    const invoice = reservedOrder.invoice_number;
    const amount = Number(reservedOrder.total_amount);

    if (
      !validId(orderId) ||
      !invoice ||
      !Number.isSafeInteger(amount) ||
      amount <= 0
    ) {
      throw new Error(
        "Data pesanan tidak valid."
      );
    }

    const { data: updatedOrder, error: updateError } =
      await supabase
        .from("orders")
        .update({
          midtrans_order_id: invoice,
          invoice_access_token_hash:
            invoiceAccessTokenHash
        })
        .eq("id", orderId)
        .eq("payment_status", "pending")
        .select("id")
        .maybeSingle();

    if (updateError) throw updateError;

    if (!updatedOrder) {
      throw new Error(
        "Gagal mengamankan invoice."
      );
    }

    const finishUrl =
      `${APP_BASE_URL}/invoice.html?order=${encodeURIComponent(orderId)}&token=${encodeURIComponent(invoiceAccessToken)}`;

    const transaction = await snap.createTransaction({
      transaction_details: {
        order_id: invoice,
        gross_amount: amount
      },

      customer_details: {
        first_name: buyerName,
        phone: phone,
        shipping_address: {
          address: address
        }
      },

      callbacks: {
        finish: finishUrl
      },

      expiry: {
        unit: "minutes",
        duration: 15
      }
    });

    if (
      !transaction.redirect_url ||
      !transaction.token
    ) {
      throw new Error(
        "Midtrans tidak memberikan tautan pembayaran."
      );
    }

    res.json({
      order_id: orderId,
      invoice_number: invoice,
      token: transaction.token,
      redirect_url: transaction.redirect_url,
      invoice_url: finishUrl,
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
// MEMERLUKAN TOKEN AKSES
// ==============================

app.get("/api/orders/:id", async (req, res) => {
  res.set("Cache-Control", "no-store, private");
  res.set("Pragma", "no-cache");

  try {
    if (!validId(req.params.id)) {
      return res.status(404).json({
        error: "Invoice tidak ditemukan."
      });
    }

    const { data: order, error } = await supabase
      .from("orders")
      .select("*")
      .eq("id", req.params.id)
      .maybeSingle();

    if (error) throw error;

    if (!order) {
      return res.status(404).json({
        error: "Invoice tidak ditemukan."
      });
    }

    const suppliedToken = req.query.token;

    if (
      !verifyInvoiceToken(
        suppliedToken,
        order.invoice_access_token_hash
      )
    ) {
      return res.status(404).json({
        error:
          "Invoice tidak ditemukan atau akses tidak valid."
      });
    }

    await expireOrders();

    const { data: refreshedOrder, error: refreshError } =
      await supabase
        .from("orders")
        .select("*")
        .eq("id", order.id)
        .maybeSingle();

    if (refreshError) throw refreshError;

    if (!refreshedOrder) {
      return res.status(404).json({
        error: "Invoice tidak ditemukan."
      });
    }

    const { data: items, error: itemsError } =
      await supabase
        .from("order_items")
        .select(
          "id,product_id,product_name,price,quantity,subtotal"
        )
        .eq("order_id", order.id);

    if (itemsError) throw itemsError;

    res.json({
      id: refreshedOrder.id,
      invoice_number: refreshedOrder.invoice_number,
      customer_name: refreshedOrder.customer_name,
      customer_phone: refreshedOrder.customer_phone,
      customer_email: refreshedOrder.customer_email,
      shipping_address: refreshedOrder.shipping_address,
      shipping_city: refreshedOrder.shipping_city,
      shipping_postal_code:
        refreshedOrder.shipping_postal_code,
      total_amount: Number(refreshedOrder.total_amount),
      payment_status: refreshedOrder.payment_status,
      order_status: refreshedOrder.order_status,
      created_at: refreshedOrder.created_at,
      expires_at: refreshedOrder.expires_at
        ? new Date(
            refreshedOrder.expires_at
          ).getTime()
        : null,
      items: (items || []).map(item => ({
        id: item.id,
        product_id: item.product_id,
        product_name: item.product_name,
        price: Number(item.price),
        quantity: item.quantity,
        subtotal: Number(item.subtotal)
      }))
    });

  } catch (error) {
    fail(res, error);
  }
});

// ==============================
// WEBHOOK MIDTRANS
// ==============================

app.post(
  "/api/midtrans/notification",
  async (req, res) => {
    try {
      const notification = req.body || {};

      if (
        !notification.order_id ||
        !notification.status_code ||
        !notification.gross_amount ||
        !notification.signature_key ||
        !notification.transaction_status
      ) {
        return res.status(400).json({
          error: "Data notifikasi tidak lengkap."
        });
      }

      // 1. VERIFIKASI SIGNATURE

      const rawSignature = [
        notification.order_id,
        notification.status_code,
        notification.gross_amount,
        MIDTRANS_SERVER_KEY
      ].join("");

      const expectedSignature = crypto
        .createHash("sha512")
        .update(rawSignature)
        .digest("hex");

      const receivedSignature = String(
        notification.signature_key
      );

      if (
        !/^[a-f0-9]{128}$/i.test(receivedSignature) ||
        !safeEqual(
          receivedSignature.toLowerCase(),
          expectedSignature
        )
      ) {
        return res.status(403).json({
          error: "Signature tidak valid."
        });
      }

      if (
        String(notification.status_code) !== "200"
      ) {
        return res.status(400).json({
          error:
            "Kode respons pembayaran tidak valid."
        });
      }

      // 2. CARI PESANAN

      const { data: order, error: orderError } =
        await supabase
          .from("orders")
          .select("*")
          .eq("invoice_number", notification.order_id)
          .maybeSingle();

      if (orderError) throw orderError;

      if (!order) {
        return res.status(404).json({
          error: "Pesanan tidak ditemukan."
        });
      }

      // 3. VERIFIKASI STATUS LANGSUNG KE MIDTRANS
      // Jangan hanya mengandalkan isi notifikasi.

      const verified = await snap.transaction.status(
        notification.order_id
      );

      if (
        !verified ||
        String(verified.order_id) !==
          String(notification.order_id) ||
        String(verified.status_code) !== "200"
      ) {
        throw new Error(
          "Verifikasi status transaksi Midtrans gagal."
        );
      }

      const paidAmount = Number(verified.gross_amount);
      const expectedAmount = Number(order.total_amount);

      if (
        !Number.isSafeInteger(paidAmount) ||
        !Number.isSafeInteger(expectedAmount) ||
        paidAmount !== expectedAmount
      ) {
        console.error(
          "Nominal pembayaran tidak cocok:",
          {
            invoice: order.invoice_number,
            paidAmount,
            expectedAmount
          }
        );

        return res.status(400).json({
          error:
            "Nominal pembayaran tidak sesuai."
        });
      }

      // Gunakan status hasil verifikasi Midtrans.

      const transactionStatus = String(
        verified.transaction_status || ""
      ).toLowerCase();

      const fraudStatus = String(
        verified.fraud_status || ""
      ).toLowerCase();

      // 4. TENTUKAN STATUS PEMBAYARAN

      const isPaid =
        transactionStatus === "settlement" ||
        (
          transactionStatus === "capture" &&
          fraudStatus !== "deny" &&
          fraudStatus !== "challenge"
        );

      // 5. PEMBAYARAN BERHASIL

      if (isPaid) {
        await recordPaymentOnce(
          order,
          verified,
          paidAmount
        );

        if (order.payment_status === "paid") {
          return res.json({
            received: true,
            already_paid: true
          });
        }

        if (order.payment_status !== "pending") {
          console.error(
            "Pembayaran masuk untuk pesanan non-pending:",
            order.invoice_number
          );

          return res.json({
            received: true,
            review_required: true
          });
        }

        const expiresAt = safeDate(order.expires_at);

        const paidAt =
          safeDate(verified.settlement_time) ||
          safeDate(verified.transaction_time) ||
          Date.now();

        if (
          expiresAt &&
          paidAt > expiresAt
        ) {
          console.error(
            "Pembayaran terlambat, perlu pemeriksaan manual:",
            order.invoice_number
          );

          return res.json({
            received: true,
            review_required: true
          });
        }

        // Function SQL mengunci order dan hanya
        // mengubah status jika masih pending.

        const { error: paidError } =
          await supabase.rpc(
            "mark_order_paid",
            {
              p_order_id: order.id,
              p_midtrans_order_id:
                notification.order_id
            }
          );

        if (paidError) throw paidError;

        // Periksa hasil perubahan status.

        const {
          data: updatedOrder,
          error: verifyError
        } = await supabase
          .from("orders")
          .select("payment_status,order_status")
          .eq("id", order.id)
          .maybeSingle();

        if (verifyError) throw verifyError;

        if (
          updatedOrder?.payment_status !== "paid"
        ) {
          console.error(
            "Pembayaran perlu pemeriksaan manual:",
            order.invoice_number
          );

          return res.json({
            received: true,
            review_required: true
          });
        }

        return res.json({
          received: true,
          paid: true
        });
      }

      // 6. CATAT STATUS NON-PAID

      await recordPaymentOnce(
        order,
        verified,
        paidAmount
      );

      // 7. STATUS FINAL YANG BOLEH MELEPAS RESERVASI

      if (transactionStatus === "expire") {
        await releaseOrder(
          order.id,
          "expired"
        );
      }

      if (transactionStatus === "cancel") {
        await releaseOrder(
          order.id,
          "cancelled"
        );
      }

      // DENY TIDAK LANGSUNG MELEPAS RESERVASI.
      // Midtrans dapat mengirim status lanjutan
      // setelah proses percobaan pembayaran.

      if (transactionStatus === "deny") {
        console.log(
          "Pembayaran ditolak, menunggu status lanjutan:",
          order.invoice_number
        );
      }

      // CAPTURE CHALLENGE / DENY TIDAK DIANGGAP PAID.
      // Jangan melepas stok otomatis untuk status review.

      if (
        transactionStatus === "capture" &&
        (
          fraudStatus === "challenge" ||
          fraudStatus === "deny"
        )
      ) {
        console.log(
          "Transaksi memerlukan pemeriksaan fraud:",
          order.invoice_number
        );
      }

      return res.json({
        received: true
      });

    } catch (error) {
      fail(res, error);
    }
  }
);

// ==============================
// ADMIN: DATA DASHBOARD
// ==============================

app.get(
  "/api/admin/data",
  adminOnly,
  async (req, res) => {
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
          .order("created_at", {
            ascending: false
          });

      if (productError) throw productError;

      res.json({
        categories: categories || [],
        products: (products || []).map(p => ({
          ...p,
          image: p.image_url || ""
        }))
      });

    } catch (error) {
      fail(res, error);
    }
  }
);

// ==============================
// ADMIN: KATEGORI
// ==============================

app.post(
  "/api/admin/categories",
  adminOnly,
  async (req, res) => {
    try {
      const name = cleanText(
        req.body?.name,
        80
      );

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
  }
);

app.put(
  "/api/admin/categories/:id",
  adminOnly,
  async (req, res) => {
    try {
      if (!validId(req.params.id)) {
        return res.status(400).json({
          error: "ID kategori tidak valid."
        });
      }

      const name = cleanText(
        req.body?.name,
        80
      );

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
        .maybeSingle();

      if (error) throw error;

      if (!data) {
        return res.status(404).json({
          error: "Kategori tidak ditemukan."
        });
      }

      res.json(data);

    } catch (error) {
      fail(res, error);
    }
  }
);

app.delete(
  "/api/admin/categories/:id",
  adminOnly,
  async (req, res) => {
    try {
      if (!validId(req.params.id)) {
        return res.status(400).json({
          error: "ID kategori tidak valid."
        });
      }

      const { data, error } = await supabase
        .from("categories")
        .delete()
        .eq("id", req.params.id)
        .select("id")
        .maybeSingle();

      if (error) {
        if (error.code === "23503") {
          return res.status(409).json({
            error:
              "Kategori masih digunakan oleh produk. Pindahkan produk ke kategori lain terlebih dahulu."
          });
        }

        throw error;
      }

      if (!data) {
        return res.status(404).json({
          error: "Kategori tidak ditemukan."
        });
      }

      res.json({
        success: true
      });

    } catch (error) {
      fail(res, error);
    }
  }
);

// ==============================
// ADMIN: TAMBAH PRODUK
// ==============================

app.post(
  "/api/admin/products",
  adminOnly,
  async (req, res) => {
    try {
      const {
        name,
        description,
        price,
        image_url,
        stock,
        category_id,
        status
      } = req.body || {};

      const productName = cleanText(
        name,
        150
      );

      if (
        !productName ||
        !validPrice(price)
      ) {
        return res.status(400).json({
          error:
            "Nama dan harga produk wajib diisi dengan benar."
        });
      }

      const productStatus =
        status || "available";

      if (
        ![
          "available",
          "sold_out",
          "hidden"
        ].includes(productStatus)
      ) {
        return res.status(400).json({
          error: "Status produk tidak valid."
        });
      }

      const productStock =
        stock === undefined
          ? 1
          : Number(stock);

      if (!validStock(productStock)) {
        return res.status(400).json({
          error:
            "Stok harus berupa angka bulat minimal 0."
        });
      }

      if (
        productStatus === "available" &&
        productStock < 1
      ) {
        return res.status(400).json({
          error:
            "Produk tersedia harus memiliki stok minimal 1."
        });
      }

      if (!validImageUrl(image_url)) {
        return res.status(400).json({
          error:
            "URL foto harus berupa alamat HTTP atau HTTPS yang valid."
        });
      }

      const finalCategoryId =
        category_id || null;

      if (
        !(await categoryExists(finalCategoryId))
      ) {
        return res.status(400).json({
          error: "Kategori produk tidak ditemukan."
        });
      }

      const finalStock =
        productStatus === "sold_out"
          ? 0
          : productStock;

      const { data, error } = await supabase
        .from("products")
        .insert({
          name: productName,
          description: cleanText(
            description,
            2000
          ),
          price: Number(price),
          image_url: cleanText(
            image_url,
            2000
          ),
          category_id: finalCategoryId,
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
  }
);

// ==============================
// ADMIN: EDIT PRODUK
// ==============================

app.patch(
  "/api/admin/products/:id",
  adminOnly,
  async (req, res) => {
    try {
      if (!validId(req.params.id)) {
        return res.status(400).json({
          error: "ID produk tidak valid."
        });
      }

      const p = req.body || {};
      const update = {};

      const {
        data: currentProduct,
        error: currentError
      } = await supabase
        .from("products")
        .select("id,stock,status")
        .eq("id", req.params.id)
        .maybeSingle();

      if (currentError) throw currentError;

      if (!currentProduct) {
        return res.status(404).json({
          error: "Produk tidak ditemukan."
        });
      }

      if (
        currentProduct.status === "reserved"
      ) {
        return res.status(409).json({
          error:
            "Produk sedang dipesan. Tunggu sampai pesanan selesai atau kedaluwarsa."
        });
      }

      if (p.name !== undefined) {
        const name = cleanText(
          p.name,
          150
        );

        if (!name) {
          return res.status(400).json({
            error:
              "Nama produk tidak boleh kosong."
          });
        }

        update.name = name;
      }

      if (p.description !== undefined) {
        update.description = cleanText(
          p.description,
          2000
        );
      }

      if (p.price !== undefined) {
        if (!validPrice(p.price)) {
          return res.status(400).json({
            error:
              "Harga harus berupa angka bulat lebih dari 0."
          });
        }

        update.price = Number(p.price);
      }

      if (p.image_url !== undefined) {
        if (!validImageUrl(p.image_url)) {
          return res.status(400).json({
            error:
              "URL foto harus berupa alamat HTTP atau HTTPS yang valid."
          });
        }

        update.image_url = cleanText(
          p.image_url,
          2000
        );
      }

      if (p.category_id !== undefined) {
        const categoryId =
          p.category_id || null;

        if (!(await categoryExists(categoryId))) {
          return res.status(400).json({
            error:
              "Kategori produk tidak ditemukan."
          });
        }

        update.category_id = categoryId;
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
          ![
            "available",
            "sold_out",
            "hidden"
          ].includes(p.status)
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

      const finalStatus =
        update.status || currentProduct.status;

      const finalStock =
        update.stock !== undefined
          ? update.stock
          : currentProduct.stock;

      if (
        finalStatus === "available" &&
        finalStock < 1
      ) {
        return res.status(400).json({
          error:
            "Produk tersedia harus memiliki stok minimal 1."
        });
      }

      update.updated_at =
        new Date().toISOString();

      const { data, error } = await supabase
        .from("products")
        .update(update)
        .eq("id", req.params.id)
        .neq("status", "reserved")
        .select()
        .maybeSingle();

      if (error) throw error;

      if (!data) {
        return res.status(409).json({
          error:
            "Produk sedang dipesan dan tidak bisa diedit."
        });
      }

      res.json(data);

    } catch (error) {
      fail(res, error);
    }
  }
);

// ==============================
// 404 API
// ==============================

app.use("/api", (req, res) => {
  res.status(404).json({
    error: "Endpoint tidak ditemukan."
  });
});

// ==============================
// ERROR JSON
// ==============================

app.use((error, req, res, next) => {
  console.error("Request error:", error);

  if (res.headersSent) {
    return next(error);
  }

  res.status(400).json({
    error: "Format permintaan tidak valid."
  });
});

// ==============================
// JALANKAN SERVER
// ==============================

app.listen(PORT, () => {
  console.log(
    `GUMI STORE berjalan di port ${PORT}`
  );
});
