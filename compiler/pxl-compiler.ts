import * as fs from "fs";

const OP_LAYER_BEGIN = 0x01;
const OP_GRAD_LINEAR = 0x10;
const OP_MAT_PROC = 0x20;
const OP_MASK_POLY = 0x30;
const OP_LAYER_END = 0xff;

class ByteWriter {
  private buf: number[] = [];

  u8(v: number) { this.buf.push(v & 0xff); }
  u16le(v: number) { this.u8(v); this.u8(v >> 8); }
  i16le(v: number) { this.u16le(v < 0 ? v + 0x10000 : v); }
  u32le(v: number) {
    this.u8(v); this.u8(v >> 8); this.u8(v >> 16); this.u8(v >> 24);
  }
  f16Approx(v: number) {
    this.u16le(Math.round(v * 256));
  }
  varint(v: number) {
    let n = v >>> 0;
    while (n >= 0x80) {
      this.u8((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    this.u8(n);
  }
  zigzagVarint(v: number) {
    const zz = (v << 1) ^ (v >> 31);
    this.varint(zz >>> 0);
  }
  bytes(arr: number[] | Uint8Array) {
    for (const b of arr) this.u8(b);
  }
  toUint8Array(): Uint8Array {
    return new Uint8Array(this.buf);
  }
}

function hexToRgba(hex: string): [number, number, number, number] {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const a = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) : 255;
  return [r, g, b, a];
}

class PxlBinaryEmitter {
  private out = new ByteWriter();
  private chunkId = 0;

  writeHeader(width: number, height: number, oklch = true, streaming = true) {
    this.out.bytes([0x50, 0x58, 0x4c, 0x42]); // "PXLB"
    this.out.u8(0x01); // version 1
    this.out.u8((oklch ? 1 : 0) | (streaming ? 2 : 0)); // flags
    this.out.u16le(width);
    this.out.u16le(height);
    this.out.u16le(0x0000); // reserved
  }

  private emitChunk(opcode: number, buildPayload: (w: ByteWriter) => void) {
    const payload = new ByteWriter();
    buildPayload(payload);
    const data = payload.toUint8Array();

    this.out.varint(this.chunkId++);
    this.out.u8(opcode);
    this.out.varint(data.length);
    this.out.bytes(data);
  }

  layerBegin(layerId: number, blendMode = 0, opacity = 255) {
    this.emitChunk(OP_LAYER_BEGIN, (w) => {
      w.u8(layerId);
      w.u8(blendMode);
      w.u8(opacity);
    });
  }

  gradLinear(angleDeg: number, stops: Array<{ offset: number; hex: string }>) {
    this.emitChunk(OP_GRAD_LINEAR, (w) => {
      w.i16le(angleDeg);
      w.u8(stops.length);
      for (const s of stops) {
        w.u8(Math.round(s.offset * 255));
        w.bytes(hexToRgba(s.hex));
      }
    });
  }

  maskPoly(points: Array<[number, number]>) {
    this.emitChunk(OP_MASK_POLY, (w) => {
      w.varint(points.length);
      let prevX = 0, prevY = 0;
      for (const [x, y] of points) {
        w.zigzagVarint(x - prevX);
        w.zigzagVarint(y - prevY);
        prevX = x;
        prevY = y;
      }
    });
  }

  matProc(matType: number, seed: number, scale: number, tintHex: string) {
    this.emitChunk(OP_MAT_PROC, (w) => {
      w.u8(matType);
      w.u32le(seed);
      w.f16Approx(scale);
      w.bytes(hexToRgba(tintHex));
    });
  }

  layerEnd() {
    this.emitChunk(OP_LAYER_END, () => {});
  }

  finish(): Uint8Array {
    return this.out.toUint8Array();
  }
}

// Compile sample 1920x1080 scene
const emitter = new PxlBinaryEmitter();
emitter.writeHeader(1920, 1080, true, true);

// Layer 0: Base Sky Gradient
emitter.layerBegin(0, 0, 255);
emitter.gradLinear(135, [
  { offset: 0.0, hex: "#1A1A2E" },
  { offset: 0.6, hex: "#16213E" },
  { offset: 1.0, hex: "#0F3460" },
]);
emitter.layerEnd();

// Layer 1: Procedural Asphalt Ground with Delta-Encoded Polygon Mask
emitter.layerBegin(1, 0, 255);
emitter.maskPoly([
  [0, 700],
  [1920, 700],
  [1920, 1080],
  [0, 1080],
]);
emitter.matProc(1 /* asphalt */, 42, 1.5, "#2B2D42");
emitter.layerEnd();

const binary = emitter.finish();
fs.writeFileSync("scene.pxlb", binary);
console.log(`Compiled scene.pxlb: ${binary.length} bytes (vs ~100,000+ bytes AVIF / 6MB raw bitmap)`);
