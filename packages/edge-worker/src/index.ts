export interface Env {
  ORIGIN_PROXY: string;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Handle CORS preflight
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "*",
        },
      });
    }

    const targetUrl = url.searchParams.get("url");
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      return new Response("Missing or invalid ?url= parameter", { status: 400 });
    }

    // 1. Check Cloudflare global edge cache first
    const cache = caches.default;
    const cacheKey = new Request(url.toString(), { method: "GET" });
    const cached = await cache.match(cacheKey);
    if (cached) {
      const hitHeaders = new Headers(cached.headers);
      hitHeaders.set("X-PXL-Edge-Cache", "HIT");
      return new Response(cached.body, { status: cached.status, headers: hitHeaders });
    }

    // 2. Cache miss -> fetch once from Render origin
    const originUrl = `${env.ORIGIN_PROXY}?url=${encodeURIComponent(targetUrl)}`;
    const originRes = await fetch(originUrl);
    if (!originRes.ok) {
      return new Response(`Origin error: HTTP ${originRes.status}`, { status: originRes.status });
    }

    const headers = new Headers(originRes.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set(
      "Access-Control-Expose-Headers",
      "X-PXL-Original-Bytes, X-PXL-Compiled-Bytes, X-PXL-Savings-Percent, X-PXL-Cache, X-PXL-Edge-Cache"
    );
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
    headers.set("X-PXL-Edge-Cache", "MISS");

    const responseToCache = new Response(originRes.body, {
      status: 200,
      headers,
    });

    // Save to Cloudflare edge cache without blocking the response
    ctx.waitUntil(cache.put(cacheKey, responseToCache.clone()));
    return responseToCache;
  },
};