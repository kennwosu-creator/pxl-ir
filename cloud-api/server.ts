import express from "express";
import multer from "multer";
import sharp from "sharp";
import cors from "cors";

const app = express();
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
app.listen(PORT, () => {
  console.log(`PXL-IR Cloud Auto-Compiler running on http://localhost:${PORT}`);
  console.log(`  POST http://localhost:${PORT}/compile (multipart field: "image")`);
});
