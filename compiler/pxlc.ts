import * as fs from "fs";
import * as path from "path";

// --- Opcodes ---
const OP_LAYER_BEGIN = 0x01;
const OP_GRAD_LINEAR = 0x10;
const OP_MAT_PROC = 0x20;
const OP_MASK_POLY = 0x30;
const OP_PATH_VECTOR = 0x50;
const OP_LAYER_END = 0xff;

const MAT_IDS: Record<string, number> = {
  asphalt: 1,
  concrete: 2,
  grass: 3,
  grain: 4,
};

// --- 1. Lexer ---
type TokenType = "IDENT" | "NUMBER" | "HEX" | "STRING" | "SYMBOL" | "EOF";
interface Token { type: TokenType; value: string; line: number; }

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;

  while (i < input.length) {
    const ch = input[i];

    // Whitespace
    if (/\s/.test(ch)) {
      if (ch === "\n") line++;
      i++;
      continue;
    }

    // Comments
    if (ch === "/" && input[i + 1] === "/") {
      while (i < input.length && input[i] !== "\n") i++;
      continue;
    }

    // Arrow symbol "->"
    if (ch === "-" && input[i + 1] === ">") {
      tokens.push({ type: "SYMBOL", value: "->", line });
      i += 2;
      continue;
    }

    // Hex colors
    if (ch === "#") {
      let val = "#";
      i++;
      while (i < input.length && /[0-9a-fA-F]/.test(input[i])) val += input[i++];
      tokens.push({ type: "HEX", value: val, line });
      continue;
    }

    // String literals
    if (ch === '"') {
      let val = "";
      i++;
      while (i < input.length && input[i] !== '"') val += input[i++];
      i++; // skip closing quote
      tokens.push({ type: "STRING", value: val, line });
      continue;
    }

    // Numbers (int/float, optional negative)
    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(input[i + 1] || ""))) {
      let val = ch;
      i++;
      while (i < input.length && /[0-9.]/.test(input[i])) val += input[i++];
      // Skip optional unit suffixes like "deg" or "v"
      if (input.slice(i, i + 3) === "deg") i += 3;
      tokens.push({ type: "NUMBER", value: val, line });
      continue;
    }

    // Identifiers / @pxl
    if (/[a-zA-Z_@]/.test(ch)) {
      let val = ch;
      i++;
      while (i < input.length && /[a-zA-Z0-9_.]/.test(input[i])) val += input[i++];
      tokens.push({ type: "IDENT", value: val, line });
      continue;
    }

    // Single-char symbols
    if ("(){}[],:".includes(ch)) {
      tokens.push({ type: "SYMBOL", value: ch, line });
      i++;
      continue;
    }

    throw new Error(`Unexpected character '${ch}' at line ${line}`);
  }

  tokens.push({ type: "EOF", value: "", line });
  return tokens;
}

// --- 2. Recursive-Descent Parser ---
interface AstGrad { kind: "grad"; angle: number; stops: Array<{ offset: number; hex: string }>; }
interface AstMask { kind: "mask"; points: Array<[number, number]>; }
interface AstMat  { kind: "mat"; name: string; seed: number; scale: number; tint: string; }
interface AstPath { kind: "path"; fill: string; d: string; }
type AstStmt = AstGrad | AstMask | AstMat | AstPath;

interface AstLayer { id: number; name: string; stmts: AstStmt[]; }
interface AstProgram { width: number; height: number; oklch: boolean; layers: AstLayer[]; }

class Parser {
  private pos = 0;
  constructor(private tokens: Token[]) {}

  private peek() { return this.tokens[this.pos]; }
  private next() { return this.tokens[this.pos++]; }
  private expect(expected: string) {
    const t = this.next();
    if (t.value !== expected) {
      throw new Error(`Expected '${expected}' but got '${t.value}' at line ${t.line}`);
    }
    return t;
  }

  parse(): AstProgram {
    // @pxl v1.0 canvas(1920, 1080) colorspace(oklch)
    this.expect("@pxl");
    this.next(); // version token (e.g. v1.0)
    this.expect("canvas");
    this.expect("(");
    const width = Number(this.next().value);
    this.expect(",");
    const height = Number(this.next().value);
    this.expect(")");
    this.expect("colorspace");
    this.expect("(");
    const cs = this.next().value.toLowerCase();
    this.expect(")");

    const layers: AstLayer[] = [];
    while (this.peek().type !== "EOF") {
      layers.push(this.parseLayer());
    }

    return { width, height, oklch: cs === "oklch", layers };
  }

  private parseLayer(): AstLayer {
    this.expect("layer");
    const id = Number(this.next().value);
    const name = this.next().value;
    this.expect("{");
    const stmts: AstStmt[] = [];

    while (this.peek().value !== "}") {
      const kw = this.peek().value;
      if (kw === "grad") stmts.push(this.parseGrad());
      else if (kw === "mask") stmts.push(this.parseMask());
      else if (kw === "mat") stmts.push(this.parseMat());
      else if (kw === "path") stmts.push(this.parsePath());
      else throw new Error(`Unknown statement '${kw}' at line ${this.peek().line}`);
    }
    this.expect("}");
    return { id, name, stmts };
  }

  private parseGrad(): AstGrad {
    this.expect("grad");
    this.expect("linear");
    this.expect("(");
    this.expect("angle");
    this.expect(":");
    const angle = Number(this.next().value);
    this.expect(")");
    this.expect("[");
    const stops: Array<{ offset: number; hex: string }> = [];
    while (this.peek().value !== "]") {
      const offset = Number(this.next().value);
      this.expect("->");
      const hex = this.next().value;
      stops.push({ offset, hex });
      if (this.peek().value === ",") this.next();
    }
    this.expect("]");
    return { kind: "grad", angle, stops };
  }

  private parseMask(): AstMask {
    this.expect("mask");
    this.expect("poly");
    this.expect("[");
    const points: Array<[number, number]> = [];
    while (this.peek().value !== "]") {
      this.expect("(");
      const x = Number(this.next().value);
      this.expect(",");
      const y = Number(this.next().value);
      this.expect(")");
      points.push([x, y]);
      if (this.peek().value === ",") this.next();
    }
    this.expect("]");
    return { kind: "mask", points };
  }

  private parseMat(): AstMat {
    this.expect("mat");
    const name = this.next().value;
    let seed = 0, scale = 1.0, tint = "#888888";
    this.expect("(");
    while (this.peek().value !== ")") {
      const key = this.next().value;
      this.expect(":");
      const val = this.next().value;
      if (key === "seed") seed = Number(val);
      else if (key === "scale") scale = Number(val);
      else if (key === "tint") tint = val;
      if (this.peek().value === ",") this.next();
    }
    this.expect(")");
    return { kind: "mat", name, seed, scale, tint };
  }

  private parsePath(): AstPath {
    this.expect("path");
    this.expect("fill");
    this.expect("(");
    const fill = this.next().value;
    this.expect(")");
    this.expect("d");
    this.expect("(");
    const d = this.next().value;
    this.expect(")");
    return { kind: "path", fill, d };
  }
}

// --- 3. Binary Emitter ---
class ByteWriter {
  private buf: number[] = [];
  u8(v: number) { this.buf.push(v & 0xff); }
  u16le(v: number) { this.u8(v); this.u8(v >> 8); }
  i16le(v: number) { this.u16le(v < 0 ? v + 0x10000 : v); }
  u32le(v: number) { this.u8(v); this.u8(v >> 8); this.u8(v >> 16); this.u8(v >> 24); }
  f16Approx(v: number) { this.u16le(Math.round(v * 256)); }
  varint(v: number) {
    let n = v >>> 0;
    while (n >= 0x80) { this.u8((n & 0x7f) | 0x80); n >>>= 7; }
    this.u8(n);
  }
  zigzagVarint(v: number) {
    const zz = (v << 1) ^ (v >> 31);
    this.varint(zz >>> 0);
  }
  bytes(arr: number[] | Uint8Array) { for (const b of arr) this.u8(b); }
  str(s: string) {
    const enc = new TextEncoder().encode(s);
    this.varint(enc.length);
    this.bytes(enc);
  }
  toUint8Array() { return new Uint8Array(this.buf); }
}

function hexToRgba(hex: string): [number, number, number, number] {
  const clean = hex.replace("#", "");
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
    clean.length === 8 ? parseInt(clean.slice(6, 8), 16) : 255,
  ];
}

function emitBinary(ast: AstProgram): Uint8Array {
  const out = new ByteWriter();
  let chunkId = 0;

  const emitChunk = (opcode: number, fn: (w: ByteWriter) => void) => {
    const p = new ByteWriter();
    fn(p);
    const data = p.toUint8Array();
    out.varint(chunkId++);
    out.u8(opcode);
    out.varint(data.length);
    out.bytes(data);
  };

  // 12-byte Header
  out.bytes([0x50, 0x58, 0x4c, 0x42]); // "PXLB"
  out.u8(0x01);
  out.u8((ast.oklch ? 1 : 0) | 2); // streaming = true
  out.u16le(ast.width);
  out.u16le(ast.height);
  out.u16le(0x0000);

  for (const layer of ast.layers) {
    emitChunk(OP_LAYER_BEGIN, (w) => {
      w.u8(layer.id);
      w.u8(0); // blend mode normal
      w.u8(255); // full opacity
    });

    for (const stmt of layer.stmts) {
      if (stmt.kind === "grad") {
        emitChunk(OP_GRAD_LINEAR, (w) => {
          w.i16le(stmt.angle);
          w.u8(stmt.stops.length);
          for (const s of stmt.stops) {
            w.u8(Math.round(s.offset * 255));
            w.bytes(hexToRgba(s.hex));
          }
        });
      } else if (stmt.kind === "mask") {
        emitChunk(OP_MASK_POLY, (w) => {
          w.varint(stmt.points.length);
          let px = 0, py = 0;
          for (const [x, y] of stmt.points) {
            w.zigzagVarint(x - px);
            w.zigzagVarint(y - py);
            px = x; py = y;
          }
        });
      } else if (stmt.kind === "mat") {
        emitChunk(OP_MAT_PROC, (w) => {
          w.u8(MAT_IDS[stmt.name] ?? 0);
          w.u32le(stmt.seed);
          w.f16Approx(stmt.scale);
          w.bytes(hexToRgba(stmt.tint));
        });
      } else if (stmt.kind === "path") {
        emitChunk(OP_PATH_VECTOR, (w) => {
          w.bytes(hexToRgba(stmt.fill));
          w.str(stmt.d);
        });
      }
    }

    emitChunk(OP_LAYER_END, () => {});
  }

  return out.toUint8Array();
}

// --- 4. CLI Entrypoint ---
const args = process.argv.slice(2);
if (args.length === 0) {
  console.log("Usage: npx tsx pxlc.ts <input.pxl> [-o output.pxlb] [--stats]");
  process.exit(1);
}

const inputPath = args[0];
const outIdx = args.indexOf("-o");
const outputPath = outIdx !== -1 ? args[outIdx + 1] : inputPath.replace(/\.pxl$/i, ".pxlb");
const showStats = args.includes("--stats");

const source = fs.readFileSync(inputPath, "utf-8");
const tokens = tokenize(source);
const ast = new Parser(tokens).parse();
const binary = emitBinary(ast);

fs.writeFileSync(outputPath, binary);
console.log(`Compiled ${path.basename(inputPath)} -> ${path.basename(outputPath)} (${binary.length} bytes)`);

if (showStats) {
  const rawBitmap = ast.width * ast.height * 4;
  console.log(`  Canvas:      ${ast.width}x${ast.height} (${ast.oklch ? "OKLCH" : "sRGB"})`);
  console.log(`  Layers:      ${ast.layers.length}`);
  console.log(`  Source .pxl: ${Buffer.byteLength(source, "utf-8")} bytes`);
  console.log(`  Binary:      ${binary.length} bytes (${((1 - binary.length / rawBitmap) * 100).toFixed(5)}% smaller than raw bitmap)`);
}
