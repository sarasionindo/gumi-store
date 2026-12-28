
import { handleAsNodeRequest } from "cloudflare:node";

let appPromise;

async function getApp(env) {
  if (!appPromise) {
    process.env.CLOUDFLARE_WORKERS = "true";

    process.env.SUPABASE_URL =
      env.SUPABASE_URL || "";

    process.env.SUPABASE_SECRET_KEY =
      env.SUPABASE_SECRET_KEY ||
      env.SUPABASE_SERVICE_ROLE_KEY ||
      "";

    process.env.ADMIN_KEY =
      env.ADMIN_KEY || "";

    process.env.APP_BASE_URL =
      env.APP_BASE_URL || "";

    process.env.NODE_ENV =
      env.NODE_ENV || "production";

    appPromise = import("./server.js").then(({ default: app }) => {
      app.listen(3000);
      return app;
    });
  }

  return appPromise;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method;
    const pathname = url.pathname;

    let limiter = null;
    let errorMessage = "";

    if (method === "POST" && pathname === "/api/orders") {
      limiter = env.CHECKOUT_LIMITER;
      errorMessage =
        "Terlalu banyak percobaan checkout. Coba lagi nanti.";
    } else if (
      method === "POST" &&
      pathname === "/api/admin/upload"
    ) {
      limiter = env.UPLOAD_LIMITER;
      errorMessage =
        "Terlalu banyak upload. Coba lagi nanti.";
    } else if (pathname.startsWith("/api/admin/")) {
      limiter = env.ADMIN_LIMITER;
      errorMessage =
        "Terlalu banyak permintaan admin. Coba lagi nanti.";
    }

    if (limiter) {
      const ip =
        request.headers.get("cf-connecting-ip") || "local";

      const { success } = await limiter.limit({
        key: ip
      });

      if (!success) {
        return Response.json(
          { error: errorMessage },
          { status: 429 }
        );
      }
    }

    await getApp(env);

    return handleAsNodeRequest(3000, request);
  }
};
