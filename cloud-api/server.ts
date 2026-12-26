import express from "express";
import multer from "multer";
import sharp from "sharp";
import cors from "cors";

const app = express();

// Stripe Webhook — MUST be before app.use(express.json()) for raw signature verification
app.post(
  "/webhooks/stripe",
  express.raw({ type: "application/json" }),
  async (req: express.Request, res: express.Response) => {
    const Stripe = (await import("stripe")).default;
    const crypto = await import("crypto");
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY as string);

    const sig = req.headers["stripe-signature"] as string;
    let event: any;

    try {
      event = stripe.webhooks.constructEvent(
        req.body,
        sig,
        process.env.STRIPE_WEBHOOK_SECRET as string
      );
    } catch (err: any) {
      console.error("Stripe webhook signature verification failed:", err.message);
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    if (event.type === "checkout.session.completed") {
      const session = event.data.object;
      const apiKey = "pxl_live_" + crypto.randomBytes(24).toString("hex");
      const customerEmail = session.customer_details?.email || "unknown";
      const plan = session.metadata?.plan || "pro";

      const kvPayload = JSON.stringify({
        active: true,
        plan,
        email: customerEmail,
        stripeSessionId: session.id,
        createdAt: new Date().toISOString(),
      });

      const cfUrl = `https://api.cloudflare.com/client/v4/accounts/${process.env.CF_ACCOUNT_ID}/storage/kv/namespaces/${process.env.CF_KV_NAMESPACE_ID}/values/${apiKey}`;

      const cfRes = await fetch(cfUrl, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${process.env.CF_API_TOKEN}`,
          "Content-Type": "text/plain",
        },
        body: kvPayload,
      });

      if (!cfRes.ok) {
        const errText = await cfRes.text();
        console.error("Cloudflare KV write failed:", errText);
        return res.status(500).send("KV provisioning failed");
      }

      console.log(`Provisioned PXL-IR API key for ${customerEmail}: ${apiKey}`);
    }

    return res.json({ received: true });
  }
);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

app.use(cors());

// Opcodes
const OP_LAYER_BEGIN = 0x01;
const OP_GRAD_LINEAR = 0x10;
const OP_PATCH_RASTER = 0x40;
const OP_LAYER_END = 0xff;

class ByteWriter {
  private buf: number[] = [];
  u8(v: number) { this.buf.push(v & 0xff); }
  u16le(v: number) { this.u8(v); this.u8(v >> 8); }
  i16le(v: number) { this.u16le(v < 0 ? v + 0x10000 : v); }
  varint(v: number) {
    let n = v >>> 0;
    while (n >= 0x80) { this.u8((n & 0x7f) | 0x80); n >>>= 7; }
    this.u8(n);
  }
  bytes(arr: number[] | Uint8Array | Buffer) {
    for (let i = 0; i < arr.length; i++) this.u8(arr[i]);
  }
  toBuffer(): Buffer { return Buffer.from(this.buf); }
}

function compileToPxlb(
  width: number,
  height: number,
  topRgba: [number, number, number, number],
  bottomRgba: [number, number, number, number],
  patchBytes: Buffer
): Buffer {
  const out = new ByteWriter();
  let chunkId = 0;

  const emitChunk = (opcode: number, fn: (w: ByteWriter) => void) => {
    const p = new ByteWriter();
    fn(p);
    const data = p.toBuffer();
    out.varint(chunkId++);
    out.u8(opcode);
    out.varint(data.length);
    out.bytes(data);
  };

  // 12-byte Header
  out.bytes([0x50, 0x58, 0x4c, 0x42]); // "PXLB"
  out.u8(0x01); // version 1
  out.u8(0x03); // flags: OKLCH + streaming
  out.u16le(width);
  out.u16le(height);
  out.u16le(0x0000);

  // Layer 0: Instant Gradient Base
  emitChunk(OP_LAYER_BEGIN, (w) => { w.u8(0); w.u8(0); w.u8(255); });
  emitChunk(OP_GRAD_LINEAR, (w) => {
    w.i16le(90); // top-to-bottom
    w.u8(2); // 2 stops
    w.u8(0); w.bytes(topRgba);
    w.u8(255); w.bytes(bottomRgba);
  });
  emitChunk(OP_LAYER_END, () => {});

  // Layer 1: Compressed Raster Patch (AVIF/WebP)
  emitChunk(OP_LAYER_BEGIN, (w) => { w.u8(1); w.u8(0); w.u8(255); });
  emitChunk(OP_PATCH_RASTER, (w) => {
    w.u16le(1); // patch_id
    w.u8(1); // codec: 1 = AVIF
    w.u16le(width);
    w.u16le(height);
    w.varint(patchBytes.length);
    w.bytes(patchBytes);
  });
  emitChunk(OP_LAYER_END, () => {});

  return out.toBuffer();
}

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "pxl-ir-cloud-compiler" });
});

app.post("/compile", upload.single("image"), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: "Missing 'image' file field" });
      return;
    }

    const inputBuf = req.file.buffer;
    const meta = await sharp(inputBuf).metadata();
    const resized = await sharp(inputBuf).resize({ width: 1280, withoutEnlargement: true }).toBuffer({ resolveWithObject: true }); const width = resized.info.width;
    const height = resized.info.height;

    // Extract top & bottom dominant colors via 1x2 downsample
    const sample = await sharp(inputBuf)
      .resize(1, 2, { fit: "fill" })
      .ensureAlpha()
      .raw()
      .toBuffer();

    const topRgba: [number, number, number, number] = [sample[0], sample[1], sample[2], 255];
    const bottomRgba: [number, number, number, number] = [sample[4], sample[5], sample[6], 255];

    // Compress photographic patch to WebP
    const patchBytes = await sharp(inputBuf)
      .resize({ width: 1280, withoutEnlargement: true }).avif({ quality: 50 })
      .toBuffer();

    const pxlb = compileToPxlb(width, height, topRgba, bottomRgba, patchBytes);
    const savings = ((1 - pxlb.length / inputBuf.length) * 100).toFixed(1);

    res.setHeader("Content-Type", "application/vnd.pxl-ir");
    res.setHeader("Content-Disposition", 'attachment; filename="compiled.pxlb"');
    res.setHeader("X-PXL-Original-Bytes", String(inputBuf.length));
    res.setHeader("X-PXL-Compiled-Bytes", String(pxlb.length));
    res.setHeader("X-PXL-Savings-Percent", savings);
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.send(pxlb);

    console.log(
      `[COMPILE] ${req.file.originalname} (${inputBuf.length} B) -> compiled.pxlb (${pxlb.length} B) | ${savings}% smaller`
    );
  } catch (err: any) {
    console.error("[ERROR]", err);
    res.status(500).json({ error: err?.message ?? "Compilation failed" });
  }
});

const PORT = Number(process.env.PORT) || 4000;

// --- Stage 2: Zero-Config URL Proxy (GET /proxy?url=https://...) ---
const proxyCache = new Map<string, { buf: Buffer; origBytes: number; savings: string }>();

// --- Stage 3.3: Hardening Helpers (LRU Cache, Rate Limit, SSRF Guard) ---
const MAX_CACHE_ENTRIES = 100;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQ = 30;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT_MAX_REQ;
}

function isBlockedHost(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local")) return true;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)) return true;
    return false;
  } catch {
    return true;
  }
}

function cacheSetLRU(key: string, val: { buf: Buffer; origBytes: number; savings: string }) {
  if (proxyCache.has(key)) {
    proxyCache.delete(key);
  } else if (proxyCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = proxyCache.keys().next().value;
    if (oldestKey !== undefined) proxyCache.delete(oldestKey);
  }
  proxyCache.set(key, val);
}

app.get("/proxy", async (req, res) => {
  const targetUrl = String(req.query.url || "").trim();
  const clientIp = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").split(",")[0].trim();
  if (isRateLimited(clientIp)) { return res.status(429).send("Rate limit exceeded (max 30 requests/minute)."); }
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl) || isBlockedHost(targetUrl)) {
    return res.status(400).send("Missing or invalid ?url= parameter (must start with http:// or https://)");
  }

  try {
    // 1. Serve from cache if already compiled
    const cached = proxyCache.get(targetUrl);
    if (cached) {
      proxyCache.delete(targetUrl);
      proxyCache.set(targetUrl, cached);
      res.setHeader("Content-Type", "application/vnd.pxl-ir");
      res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Expose-Headers", "X-PXL-Original-Bytes, X-PXL-Compiled-Bytes, X-PXL-Savings-Percent, X-PXL-Cache");
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.setHeader("X-PXL-Cache", "HIT");
      res.setHeader("X-PXL-Cache-Size", String(proxyCache.size));
      res.setHeader("X-PXL-Original-Bytes", String(cached.origBytes));
      res.setHeader("X-PXL-Compiled-Bytes", String(cached.buf.length));
      res.setHeader("X-PXL-Savings-Percent", cached.savings);
      return res.send(cached.buf);
    }

    // 2. Fetch the remote image
    const upstream = await fetch(targetUrl);
    if (!upstream.ok) {
      return res.status(502).send(`Failed to fetch upstream image: HTTP ${upstream.status}`);
    }
    const inputBuf = Buffer.from(await upstream.arrayBuffer());

    // 3. Resize to max 1280px, extract average color gradient + AVIF patch
    const resized = await sharp(inputBuf)
      .resize({ width: 1280, withoutEnlargement: true })
      .toBuffer({ resolveWithObject: true });
    const width = resized.info.width;
    const height = resized.info.height;
    const stats = await sharp(resized.data).stats();
    const [r, g, b] = stats.channels.map((c) => Math.round(c.mean));
    const avifBuf = await sharp(resized.data).avif({ quality: 50 }).toBuffer();

    // 4. Emit minimal PXLB stream: Header + Layer 0 Gradient + AVIF Patch
    const varint = (n: number) => {
      const out: number[] = [];
      let v = n >>> 0;
      while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v >>>= 7; }
      out.push(v);
      return Buffer.from(out);
    };
    const chunk = (id: number, op: number, payload: Buffer) =>
      Buffer.concat([varint(id), Buffer.from([op]), varint(payload.length), payload]);

    const header = Buffer.alloc(12);
    header.write("PXLB", 0, "ascii");
    header.writeUInt8(1, 4);      // version
    header.writeUInt8(0, 5);      // flags
    header.writeUInt16LE(width, 6);
    header.writeUInt16LE(height, 8);
    header.writeUInt16LE(0, 10);  // reserved

    const gradPayload = Buffer.from([
      0x5a, 0x00, 0x02,
      0x00, r, g, b, 0xff,
      0xff, Math.max(0, r - 25), Math.max(0, g - 25), Math.max(0, b - 25), 0xff
    ]);

    const patchHeader = Buffer.alloc(7);
    patchHeader.writeUInt16LE(0, 0);      // layer/flags
    patchHeader.writeUInt8(1, 2);         // codec: 1 = AVIF
    patchHeader.writeUInt16LE(width, 3);
    patchHeader.writeUInt16LE(height, 5);
    const patchPayload = Buffer.concat([patchHeader, varint(avifBuf.length), avifBuf]);

    const pxlb = Buffer.concat([
      header,
      chunk(1, 0x01, Buffer.from([0x00, 0x00, 0xff])),
      chunk(2, 0x10, gradPayload),
      chunk(3, 0x40, patchPayload),
      chunk(4, 0xff, Buffer.alloc(0))
    ]);

    const savings = (((inputBuf.length - pxlb.length) / inputBuf.length) * 100).toFixed(1);
    cacheSetLRU(targetUrl, { buf: pxlb, origBytes: inputBuf.length, savings });

    res.setHeader("Content-Type", "application/vnd.pxl-ir");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Expose-Headers", "X-PXL-Original-Bytes, X-PXL-Compiled-Bytes, X-PXL-Savings-Percent, X-PXL-Cache");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("X-PXL-Cache", "MISS");
    res.setHeader("X-PXL-Cache-Size", String(proxyCache.size));
    res.setHeader("X-PXL-Original-Bytes", String(inputBuf.length));
    res.setHeader("X-PXL-Compiled-Bytes", String(pxlb.length));
    res.setHeader("X-PXL-Savings-Percent", savings);
    return res.send(pxlb);
  } catch (err: any) {
    return res.status(500).send(`Proxy compile error: ${err?.message ?? String(err)}`);
  }
});

app.listen(PORT, () => {
  console.log(`PXL-IR Cloud Auto-Compiler running on http://localhost:${PORT}`);
  console.log(`  POST http://localhost:${PORT}/compile (multipart field: "image")`);
});

