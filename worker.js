
import { handleAsNodeRequest } from "cloudflare:node";

process.env.CLOUDFLARE_WORKERS = "true";

const { default: app } = await import("./server.js");

app.listen(3000);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method;
    const pathname = url.pathname;

    let limiter = null;
    let errorMessage = "";

    if (method === "POST" && pathname === "/api/orders") {
      limiter = env.CHECKOUT_LIMITER;
      errorMessage = "Terlalu banyak percobaan checkout. Coba lagi nanti.";
    } else if (
      method === "POST" &&
      pathname === "/api/admin/upload"
    ) {
      limiter = env.UPLOAD_LIMITER;
      errorMessage = "Terlalu banyak upload. Coba lagi nanti.";
    } else if (pathname.startsWith("/api/admin/")) {
      limiter = env.ADMIN_LIMITER;
      errorMessage = "Terlalu banyak permintaan admin. Coba lagi nanti.";
    }

    if (limiter) {
      const ip = request.headers.get("cf-connecting-ip") || "local";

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

    return handleAsNodeRequest(3000, request);
  }
};
