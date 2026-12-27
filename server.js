
if (process.env.CLOUDFLARE_WORKERS !== "true") {
  require("dotenv").config();
}

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");
const { rateLimit } = require("express-rate-limit");
const { createClient } = require("@supabase/supabase-js");

const app = express();

// ==============================
// KONFIGURASI
// ==============================

const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;

const SUPABASE_SECRET_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;

const APP_BASE_URL = (process.env.APP_BASE_URL || "")
  .trim()
  .replace(/\/+$/, "");

const ADMIN_WHATSAPP = "6285156594921";
const QRIS_IMAGE = "/qris.png";
const STORAGE_BUCKET = "product-images";
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const IS_PRODUCTION = process.env.NODE_ENV === "production";

const ALLOWED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp"
];

const ALLOWED_PRODUCT_SIZES = [
  "Newborn",
  "0–3 bulan",
  "3–6 bulan",
  "6–12 bulan",
  "1 tahun",
  "2 tahun",
  "3 tahun",
  "XS",
  "S",
  "M",
  "L",
  "XL",
  "XXL",
  "XXXL",
  "All Size"
];

// ==============================
// VALIDASI KONFIGURASI
// ==============================


function stopForInvalidConfig(message) {
  if (process.env.CLOUDFLARE_WORKERS === "true") {
    throw new Error(message);
  }

  console.error(message);
  process.exit(1);
}

if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !ADMIN_KEY) {
  stopForInvalidConfig(
    "SUPABASE_URL, SUPABASE_SECRET_KEY, dan ADMIN_KEY wajib diisi."
  );
}

if (ADMIN_KEY.length < 24) {
  stopForInvalidConfig("ADMIN_KEY minimal 24 karakter.");
}

try {
  const supabaseUrl = new URL(SUPABASE_URL);

  if (
    supabaseUrl.protocol !== "https:" ||
    supabaseUrl.username ||
    supabaseUrl.password
  ) {
    throw new Error("SUPABASE_URL harus berupa HTTPS URL yang valid.");
  }

  if (APP_BASE_URL) {
    const baseUrl = new URL(APP_BASE_URL);

    if (
      !["http:", "https:"].includes(baseUrl.protocol) ||
      baseUrl.username ||
      baseUrl.password
    ) {
      throw new Error("APP_BASE_URL tidak valid.");
    }

    if (IS_PRODUCTION && baseUrl.protocol !== "https:") {
      throw new Error("APP_BASE_URL wajib HTTPS di production.");
    }
  }
} catch (error) {
  stopForInvalidConfig("Konfigurasi URL: " + error.message);
}


// ==============================
// KONEKSI SUPABASE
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

// ==============================
// KONFIGURASI UPLOAD FOTO
// ==============================

const uploadImage = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: MAX_IMAGE_SIZE,
    files: 1
  },

  fileFilter(req, file, callback) {
    if (!ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
      return callback(
        new Error("Format foto harus JPG, PNG, atau WEBP.")
      );
    }

    callback(null, true);
  }
});

function detectImageType(buffer) {
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return {
      mime: "image/jpeg",
      extension: "jpg"
    };
  }

  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    )
  ) {
    return {
      mime: "image/png",
      extension: "png"
    };
  }

  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return {
      mime: "image/webp",
      extension: "webp"
    };
  }

  return null;
}
// ==============================

// ==============================
// RATE LIMITER
// ==============================

// Sementara dilewati saat pengujian Cloudflare.
// Rate limit produksi akan dipasang melalui Cloudflare API.

const isCloudflareWorkers =
  process.env.CLOUDFLARE_WORKERS === "true";

const passThroughLimiter = (req, res, next) => next();

const createLimiter = options => {
  if (isCloudflareWorkers) {
    return passThroughLimiter;
  }

  return rateLimit(options);
};

const checkoutLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Terlalu banyak percobaan checkout. Coba lagi 15 menit."
  }
});

const adminLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Terlalu banyak permintaan admin. Coba lagi nanti."
  }
});

const uploadLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Terlalu banyak upload. Coba lagi nanti."
  }
});


app.disable("x-powered-by");
const TRUST_PROXY_HOPS = Number(
  process.env.TRUST_PROXY_HOPS || 0
);

if (
  !Number.isInteger(TRUST_PROXY_HOPS) ||
  TRUST_PROXY_HOPS < 0 ||
  TRUST_PROXY_HOPS > 5
) {
  throw new Error("TRUST_PROXY_HOPS tidak valid.");
}

app.set("trust proxy", TRUST_PROXY_HOPS);

app.use("/api/admin", adminLimiter);

app.use(express.json({ limit: "1mb" }));

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader(
    "Referrer-Policy",
    "strict-origin-when-cross-origin"
  );
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()"
  );
  res.setHeader("X-DNS-Prefetch-Control", "off");

  next();
});

if (process.env.CLOUDFLARE_WORKERS !== "true") {
  app.use(express.static(path.join(__dirname, "public")));
}

// ==============================
// UTILITAS
// ==============================

function fail(res, error, status = 500) {
  console.error(error);

  return res.status(status).json({
    error: status >= 500
      ? "Terjadi kesalahan pada server. Silakan coba lagi."
      : error.message || "Permintaan tidak valid."
  });
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") {
    return false;
  }

  const x = Buffer.from(a);
  const y = Buffer.from(b);

  return x.length === y.length &&
    crypto.timingSafeEqual(x, y);
}

function adminOnly(req, res, next) {
  if (!safeEqual(req.headers["x-admin-key"], ADMIN_KEY)) {
    return res.status(401).json({
      error: "Admin key salah."
    });
  }

  next();
}

function cleanText(value, max = 500) {
  return String(value || "").trim().slice(0, max);
}

function validId(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    .test(String(value || ""));
}

function validPhone(value) {
  return /^\+?[0-9]{8,16}$/.test(
    String(value || "").replace(/[\s-]/g, "")
  );
}

function validPrice(value) {
  return Number.isSafeInteger(Number(value)) &&
    Number(value) > 0;
}

function validStock(value) {
  return Number.isSafeInteger(Number(value)) &&
    Number(value) >= 0;
}

function validProductSize(value) {
  return (
    value === null ||
    value === undefined ||
    value === "" ||
    (
      typeof value === "string" &&
      ALLOWED_PRODUCT_SIZES.includes(value)
    )
  );
}

function validImageUrl(value) {
  const image = cleanText(value, 2000);

  if (!image) return true;

  try {
    const url = new URL(image);

    return (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function createInvoiceToken() {
  return crypto.randomBytes(32).toString("hex");
}

function hashInvoiceToken(token) {
  return crypto.createHash("sha256")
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

  const a = Buffer.from(hashInvoiceToken(token), "hex");
  const b = Buffer.from(storedHash, "hex");

  return crypto.timingSafeEqual(a, b);
}

async function expireOrders() {
  const { error } = await supabase.rpc("expire_pending_orders");

  if (error) throw error;
}

async function categoryExists(id) {
  if (!id) return true;
  if (!validId(id)) return false;

  const { data, error } = await supabase
    .from("categories")
    .select("id")
    .eq("id", id)
    .maybeSingle();

  if (error) throw error;

  return Boolean(data);
}

// ==============================
// TOKO
// ==============================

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

    res.set("Cache-Control", "no-store");

    res.json({
      categories: categories || [],
      products: (products || []).map(product => ({
        ...product,
        image: product.image_url || "",
        category:
          categories.find(c => c.id === product.category_id)?.name || ""
      }))
    });
  } catch (error) {
    fail(res, error);
  }
});

// ==============================
// CHECKOUT QRIS MANUAL
// ==============================

app.post("/api/orders", checkoutLimiter, async (req, res) => {
  let reservedOrder = null;

  try {
    if (!APP_BASE_URL) {
      return res.status(503).json({
        error: "Website belum dikonfigurasi untuk checkout."
      });
    }

    await expireOrders();

    const buyerName = cleanText(req.body?.buyer_name, 100);
    const phone = cleanText(req.body?.phone, 30);
    const address = cleanText(req.body?.address, 1000);
    const productId = req.body?.product_id;

    if (!buyerName || !phone || !address || !productId) {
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

    const token = createInvoiceToken();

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

    reservedOrder = Array.isArray(data) ? data[0] : data;

    if (!reservedOrder) {
      throw new Error("Gagal membuat pesanan.");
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
      throw new Error("Data pesanan tidak valid.");
    }

    const { data: updated, error: updateError } = await supabase
      .from("orders")
      .update({
        invoice_access_token_hash: hashInvoiceToken(token)
      })
      .eq("id", orderId)
      .eq("payment_status", "pending")
      .select("id")
      .maybeSingle();

    if (updateError) throw updateError;

    if (!updated) {
      throw new Error("Gagal mengamankan invoice.");
    }

    const invoiceUrl =
      `${APP_BASE_URL}/invoice.html?order=${encodeURIComponent(orderId)}&token=${encodeURIComponent(token)}`;

    res.set("Cache-Control", "no-store");

    res.json({
      order_id: orderId,
      invoice_number: invoice,
      invoice_url: invoiceUrl,
      expires_at: new Date(reservedOrder.expires_at).getTime()
    });
  } catch (error) {
    if (reservedOrder?.order_id) {
      try {
        await supabase.rpc("release_order_reservation", {
          p_order_id: reservedOrder.order_id,
          p_payment_status: "failed"
        });
      } catch (releaseError) {
        console.error("Gagal melepas reservasi:", releaseError);
      }
    }

    fail(res, error);
  }
});

// ==============================
// DETAIL INVOICE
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

    if (
      !order ||
      !verifyInvoiceToken(
        req.query.token,
        order.invoice_access_token_hash
      )
    ) {
      return res.status(404).json({
        error: "Invoice tidak ditemukan atau akses tidak valid."
      });
    }

    await expireOrders();

    const { data: refreshed, error: refreshError } = await supabase
      .from("orders")
      .select("*")
      .eq("id", order.id)
      .maybeSingle();

    if (refreshError) throw refreshError;

    if (!refreshed) {
      return res.status(404).json({
        error: "Invoice tidak ditemukan."
      });
    }

    const { data: items, error: itemsError } = await supabase
      .from("order_items")
      .select(
        "id,product_id,product_name,product_size,price,quantity,subtotal"
      )
      .eq("order_id", order.id);

    if (itemsError) throw itemsError;

    res.json({
      id: refreshed.id,
      invoice_number: refreshed.invoice_number,
      customer_name: refreshed.customer_name,
      customer_phone: refreshed.customer_phone,
      shipping_address: refreshed.shipping_address,
      shipping_city: refreshed.shipping_city,
      shipping_postal_code: refreshed.shipping_postal_code,
      total_amount: Number(refreshed.total_amount),
      payment_status: refreshed.payment_status,
      order_status: refreshed.order_status,
      created_at: refreshed.created_at,
      expires_at: refreshed.expires_at
        ? new Date(refreshed.expires_at).getTime()
        : null,
      qris_image: QRIS_IMAGE,
      admin_whatsapp: ADMIN_WHATSAPP,
      items: (items || []).map(item => ({
        ...item,
        price: Number(item.price),
        subtotal: Number(item.subtotal)
      }))
    });
  } catch (error) {
    fail(res, error);
  }
});

// ==============================
// ADMIN: DASHBOARD
// ==============================

app.get("/api/admin/data", adminOnly, async (req, res) => {
  res.set("Cache-Control", "no-store, private");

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
      .order("created_at", { ascending: false });

    if (productError) throw productError;

    const { data: orders, error: orderError } = await supabase
      .from("orders")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100);

    if (orderError) throw orderError;

    const orderIds = (orders || []).map(order => order.id);

    let items = [];

    if (orderIds.length) {
      const { data, error } = await supabase
        .from("order_items")
        .select("*")
        .in("order_id", orderIds);

      if (error) throw error;

      items = data || [];
    }

    res.json({
      categories: categories || [],
      products: (products || []).map(product => ({
        ...product,
        image: product.image_url || ""
      })),
      orders: (orders || []).map(order => {
        const {
          invoice_access_token_hash,
          ...safeOrder
        } = order;

        return {
          ...safeOrder,
          items: items.filter(item => item.order_id === order.id)
        };
      })
    });
  } catch (error) {
    fail(res, error);
  }
});

// ==============================
// ADMIN: UPLOAD FOTO PRODUK
// ==============================

app.post(
  "/api/admin/upload",
  uploadLimiter,
  adminOnly,
  (req, res, next) => {
    uploadImage.single("image")(req, res, error => {
      if (error) {
        if (error.code === "LIMIT_FILE_SIZE") {
          return res.status(400).json({
            error: "Ukuran foto maksimal 5 MB."
          });
        }

        return res.status(400).json({
          error: error.message || "Foto gagal diunggah."
        });
      }

      next();
    });
  },
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          error: "Pilih foto terlebih dahulu."
        });
      }

      const detected = detectImageType(req.file.buffer);

      if (!detected || detected.mime !== req.file.mimetype) {
        return res.status(400).json({
          error: "Isi file tidak sesuai format gambar yang diizinkan."
        });
      }

      const fileName =
        `${crypto.randomBytes(16).toString("hex")}.${detected.extension}`;

      const { error: uploadError } = await supabase.storage
        .from(STORAGE_BUCKET)
        .upload(fileName, req.file.buffer, {
          contentType: detected.mime,
          cacheControl: "31536000",
          upsert: false
        });

      if (uploadError) throw uploadError;

      const { data } = supabase.storage
        .from(STORAGE_BUCKET)
        .getPublicUrl(fileName);

      if (!data?.publicUrl) {
        throw new Error("Gagal mendapatkan URL foto.");
      }

      res.set("Cache-Control", "no-store");

      res.json({
        success: true,
        image_url: data.publicUrl
      });
    } catch (error) {
      fail(res, error);
    }
  }
);

// ==============================
// ADMIN: KONFIRMASI QRIS
// ==============================

app.post("/api/admin/orders/:id/approve", adminOnly, async (req, res) => {
  try {
    if (!validId(req.params.id)) {
      return res.status(400).json({
        error: "ID pesanan tidak valid."
      });
    }

    await expireOrders();

    const { data: order, error } = await supabase
      .from("orders")
      .select("id,payment_status,expires_at,invoice_number")
      .eq("id", req.params.id)
      .maybeSingle();

    if (error) throw error;

    if (!order) {
      return res.status(404).json({
        error: "Pesanan tidak ditemukan."
      });
    }

    if (order.payment_status === "paid") {
      return res.json({
        success: true,
        already_paid: true
      });
    }

    if (
      order.payment_status !== "pending" ||
      !order.expires_at ||
      Date.parse(order.expires_at) <= Date.now()
    ) {
      return res.status(409).json({
        error: "Pesanan sudah kedaluwarsa atau tidak menunggu pembayaran."
      });
    }

    const { error: paidError } = await supabase.rpc("mark_order_paid", {
      p_order_id: order.id,
      p_midtrans_order_id: null
    });

    if (paidError) throw paidError;

    const { data: verified, error: verifyError } = await supabase
      .from("orders")
      .select("payment_status,order_status")
      .eq("id", order.id)
      .maybeSingle();

    if (verifyError) throw verifyError;

    if (verified?.payment_status !== "paid") {
      return res.status(409).json({
        error: "Pesanan belum berhasil dikonfirmasi."
      });
    }

    res.json({
      success: true,
      invoice_number: order.invoice_number,
      payment_status: verified.payment_status,
      order_status: verified.order_status
    });
  } catch (error) {
    fail(res, error);
  }
});

// ==============================
// ADMIN: KATEGORI
// ==============================

app.post("/api/admin/categories", adminOnly, async (req, res) => {
  try {
    const name = cleanText(req.body?.name, 80);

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
    if (!validId(req.params.id)) {
      return res.status(400).json({
        error: "ID kategori tidak valid."
      });
    }

    const name = cleanText(req.body?.name, 80);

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
});

app.delete("/api/admin/categories/:id", adminOnly, async (req, res) => {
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
          error: "Kategori masih digunakan oleh produk."
        });
      }

      throw error;
    }

    if (!data) {
      return res.status(404).json({
        error: "Kategori tidak ditemukan."
      });
    }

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
    const product = req.body || {};

    const name = cleanText(product.name, 150);
    const status = product.status || "available";
    const stock = product.stock === undefined
      ? 1
      : Number(product.stock);

    const size = product.size === undefined
      ? null
      : product.size;

    if (!name || !validPrice(product.price)) {
      return res.status(400).json({
        error: "Nama dan harga produk wajib diisi dengan benar."
      });
    }

    if (!["available", "sold_out", "hidden"].includes(status)) {
      return res.status(400).json({
        error: "Status produk tidak valid."
      });
    }

    if (
      !validStock(stock) ||
      (status === "available" && stock < 1)
    ) {
      return res.status(400).json({
        error: "Stok produk tidak valid."
      });
    }

    if (!validImageUrl(product.image_url)) {
      return res.status(400).json({
        error: "URL foto tidak valid."
      });
    }

    if (!validProductSize(size)) {
      return res.status(400).json({
        error: "Ukuran produk tidak valid."
      });
    }

    const categoryId = product.category_id || null;

    if (!(await categoryExists(categoryId))) {
      return res.status(400).json({
        error: "Kategori tidak ditemukan."
      });
    }

    const { data, error } = await supabase
      .from("products")
      .insert({
        name,
        description: cleanText(product.description, 2000),
        price: Number(product.price),
        image_url: cleanText(product.image_url, 2000),
        stock: status === "sold_out" ? 0 : stock,
        category_id: categoryId,
        status,
        size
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
    if (!validId(req.params.id)) {
      return res.status(400).json({
        error: "ID produk tidak valid."
      });
    }

    const { data: current, error: currentError } = await supabase
      .from("products")
      .select("id,stock,status")
      .eq("id", req.params.id)
      .maybeSingle();

    if (currentError) throw currentError;

    if (!current) {
      return res.status(404).json({
        error: "Produk tidak ditemukan."
      });
    }

    if (current.status === "reserved") {
      return res.status(409).json({
        error: "Produk sedang dipesan."
      });
    }

    const product = req.body || {};
    const update = {};

    if (
      current.status === "sold" &&
      (product.status !== undefined || product.stock !== undefined)
    ) {
      return res.status(409).json({
        error: "Produk sudah SOLD. Status dan stok tidak dapat diubah melalui edit biasa."
      });
    }

    if (product.name !== undefined) {
      const name = cleanText(product.name, 150);

      if (!name) {
        return res.status(400).json({
          error: "Nama produk tidak boleh kosong."
        });
      }

      update.name = name;
    }

    if (product.description !== undefined) {
      update.description = cleanText(product.description, 2000);
    }

    if (product.size !== undefined) {
      if (!validProductSize(product.size)) {
        return res.status(400).json({
          error: "Ukuran produk tidak valid."
        });
      }

      update.size = product.size || null;
    }

    if (product.price !== undefined) {
      if (!validPrice(product.price)) {
        return res.status(400).json({
          error: "Harga tidak valid."
        });
      }

      update.price = Number(product.price);
    }

    if (product.image_url !== undefined) {
      if (!validImageUrl(product.image_url)) {
        return res.status(400).json({
          error: "URL foto tidak valid."
        });
      }

      update.image_url = cleanText(product.image_url, 2000);
    }

    if (product.category_id !== undefined) {
      const categoryId = product.category_id || null;

      if (!(await categoryExists(categoryId))) {
        return res.status(400).json({
          error: "Kategori tidak ditemukan."
        });
      }

      update.category_id = categoryId;
    }

    if (product.stock !== undefined) {
      if (!validStock(product.stock)) {
        return res.status(400).json({
          error: "Stok tidak valid."
        });
      }

      update.stock = Number(product.stock);
    }

    if (product.status !== undefined) {
      if (!["available", "sold_out", "hidden"].includes(product.status)) {
        return res.status(400).json({
          error: "Status produk tidak valid."
        });
      }

      update.status = product.status;

      if (product.status === "sold_out") {
        update.stock = 0;
      }
    }

    const finalStatus = update.status || current.status;
    const finalStock = update.stock !== undefined
      ? update.stock
      : current.stock;

    if (finalStatus === "available" && finalStock < 1) {
      return res.status(400).json({
        error: "Produk tersedia harus memiliki stok minimal 1."
      });
    }

    if (Object.keys(update).length === 0) {
      return res.status(400).json({
        error: "Tidak ada perubahan produk."
      });
    }

    update.updated_at = new Date().toISOString();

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
        error: "Produk sedang dipesan dan tidak bisa diedit."
      });
    }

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
    if (!validId(req.params.id)) {
      return res.status(400).json({
        error: "ID produk tidak valid."
      });
    }

    const { data: current, error: currentError } = await supabase
      .from("products")
      .select("id,status")
      .eq("id", req.params.id)
      .maybeSingle();

    if (currentError) throw currentError;

    if (!current) {
      return res.status(404).json({
        error: "Produk tidak ditemukan."
      });
    }

    if (current.status === "reserved") {
      return res.status(409).json({
        error: "Produk sedang dipesan dan tidak bisa dihapus."
      });
    }

    const { data, error } = await supabase
      .from("products")
      .delete()
      .eq("id", req.params.id)
      .neq("status", "reserved")
      .select("id")
      .maybeSingle();

    if (error) throw error;

    if (!data) {
      return res.status(409).json({
        error: "Produk sedang dipesan dan tidak bisa dihapus."
      });
    }

    res.json({
      success: true,
      message: "Produk berhasil dihapus."
    });
  } catch (error) {
    fail(res, error);
  }
});
// ==============================
// 404 API
// ==============================

app.use("/api", (req, res) => {
  res.status(404).json({
    error: "Endpoint tidak ditemukan."
  });
});

// ==============================
// ERROR HANDLER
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
// EXPORT EXPRESS APP
// ==============================

module.exports = app;

// ==============================
// JALANKAN SERVER LOKAL
// ==============================

if (process.env.CLOUDFLARE_WORKERS !== "true") {
  const server = app.listen(PORT, () => {
    console.log(`GUMI STORE berjalan di port ${PORT}`);
  });

  // ==============================
  // GRACEFUL SHUTDOWN
  // ==============================

  let isShuttingDown = false;

  function shutdown(signal) {
    if (isShuttingDown) return;

    isShuttingDown = true;

    console.log(`${signal} diterima. Server sedang dihentikan...`);

    const forceExit = setTimeout(() => {
      console.error("Shutdown timeout. Server dihentikan paksa.");
      process.exit(1);
    }, 10000);

    forceExit.unref();

    server.close(error => {
      clearTimeout(forceExit);

      if (error) {
        console.error("Gagal menghentikan server:", error);
        process.exit(1);
      }

      console.log("Semua koneksi selesai. Server berhenti dengan aman.");
      process.exit(0);
    });
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
