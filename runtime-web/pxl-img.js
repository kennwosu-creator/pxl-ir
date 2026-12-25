class StreamByteBuffer {
  constructor() { this.buf = new Uint8Array(0); this.pos = 0; }
  append(chunk) {
    const unread = this.buf.subarray(this.pos);
    const merged = new Uint8Array(unread.length + chunk.length);
    merged.set(unread, 0);
    merged.set(chunk, unread.length);
    this.buf = merged;
    this.pos = 0;
  }
  remaining() { return this.buf.length - this.pos; }
  readU8() { return this.buf[this.pos++]; }
  readU16LE() { return (this.readU8() | (this.readU8() << 8)) >>> 0; }
  readI16LE() { const v = this.readU16LE(); return v >= 0x8000 ? v - 0x10000 : v; }
  readU32LE() {
    return (this.readU8() | (this.readU8() << 8) | (this.readU8() << 16) | (this.readU8() << 24)) >>> 0;
  }
  tryReadVarint(startOffset = 0) {
    let res = 0, shift = 0, idx = startOffset;
    while (this.pos + idx < this.buf.length) {
      const b = this.buf[this.pos + idx++];
      res |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return { value: res >>> 0, size: idx - startOffset };
      shift += 7;
    }
    return null;
  }
  readVarint() {
    const r = this.tryReadVarint(0);
    this.pos += r.size;
    return r.value;
  }
  readZigzag() { const n = this.readVarint(); return (n >>> 1) ^ -(n & 1); }
  slice(len) { const s = this.buf.subarray(this.pos, this.pos + len); this.pos += len; return s; }
  readString() { return new TextDecoder().decode(this.slice(this.readVarint())); }
}

function rgba(r, g, b, a) { return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`; }

function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawProceduralMaterial(ctx, width, height, matType, seed, scale, tint) {
  const tile = document.createElement("canvas");
  const size = Math.max(32, Math.round(96 * scale));
  tile.width = size; tile.height = size;
  const tctx = tile.getContext("2d");
  const img = tctx.createImageData(size, size);
  const rand = mulberry32(seed);
  for (let i = 0; i < img.data.length; i += 4) {
    const grain = (rand() - 0.5) * (matType === 1 ? 42 : 24);
    img.data[i] = Math.max(0, Math.min(255, tint[0] + grain));
    img.data[i + 1] = Math.max(0, Math.min(255, tint[1] + grain));
    img.data[i + 2] = Math.max(0, Math.min(255, tint[2] + grain));
    img.data[i + 3] = 255;
  }
  tctx.putImageData(img, 0, 0);
  ctx.fillStyle = ctx.createPattern(tile, "repeat");
  ctx.fillRect(0, 0, width, height);
}

class PxlImageElement extends HTMLElement {
  static get observedAttributes() { return ["src", "alt", "fallback", "loading"]; }

  constructor() {
    super();
    this._loadedSrc = null;
    this._observer = null;
    this.attachShadow({ mode: "open" });
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: inline-block; line-height: 0; }
        canvas, img { display: block; width: 100%; height: auto; }
        img[hidden] { display: none; }
      </style>
      <canvas role="img"></canvas>
      <img hidden alt="" />
    `;
    this.canvas = this.shadowRoot.querySelector("canvas");
    this.fallbackImg = this.shadowRoot.querySelector("img");
    this.ctx = this.canvas.getContext("2d");
  }

  connectedCallback() {
    this._syncAccessibility();
    if (this.getAttribute("loading") === "lazy" && "IntersectionObserver" in window) {
      this._observer = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          this._observer.disconnect();
          this._observer = null;
          this._maybeLoad();
        }
      }, { rootMargin: "200px" });
      this._observer.observe(this);
    } else {
      this._maybeLoad();
    }
  }

  disconnectedCallback() {
    if (this._observer) {
      this._observer.disconnect();
      this._observer = null;
    }
  }

  attributeChangedCallback(name) {
    if (name === "alt") this._syncAccessibility();
    if (name === "src" && !this._observer) this._maybeLoad();
  }

  _syncAccessibility() {
    const alt = this.getAttribute("alt") || "";
    this.canvas.setAttribute("aria-label", alt);
    this.fallbackImg.alt = alt;
  }

  _maybeLoad() {
    const src = this.getAttribute("src");
    if (!src || !this.isConnected || this._loadedSrc === src) return;
    this._loadedSrc = src;
    this.load(src).catch((err) => this._useFallback(err));
  }

  _useFallback(err) {
    const fallback = this.getAttribute("fallback");
    this.dispatchEvent(new CustomEvent("pxl-error", { detail: { error: err?.message ?? String(err) } }));
    if (fallback) {
      this.canvas.hidden = true;
      this.fallbackImg.src = fallback;
      this.fallbackImg.hidden = false;
    }
  }

  async load(url) {
    const t0 = performance.now();
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    if (!res.body) throw new Error("ReadableStream not supported in this browser");

    const reader = res.body.getReader();
    const stream = new StreamByteBuffer();
    const ctx = this.ctx;

    let headerParsed = false;
    let width = 0, height = 0;
    let totalBytes = 0;
    let firstPaintMs = null;

    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        totalBytes += value.length;
        stream.append(value);
      }

      if (!headerParsed && stream.remaining() >= 12) {
        const magic = new TextDecoder().decode(stream.slice(4));
        if (magic !== "PXLB") throw new Error("Invalid PXLB magic header");
        stream.readU8(); // version
        stream.readU8(); // flags
        width = stream.readU16LE();
        height = stream.readU16LE();
        stream.readU16LE(); // reserved
        this.canvas.width = width;
        this.canvas.height = height;
        ctx.clearRect(0, 0, width, height);
        headerParsed = true;
      }

      while (headerParsed) {
        const idInfo = stream.tryReadVarint(0);
        if (!idInfo) break;
        if (stream.remaining() < idInfo.size + 1) break;
        const lenInfo = stream.tryReadVarint(idInfo.size + 1);
        if (!lenInfo) break;

        const totalChunkBytes = idInfo.size + 1 + lenInfo.size + lenInfo.value;
        if (stream.remaining() < totalChunkBytes) break;

        stream.readVarint(); // chunkId
        const opcode = stream.readU8();
        const payloadLen = stream.readVarint();
        const p = new StreamByteBuffer();
        p.append(stream.slice(payloadLen));

        switch (opcode) {
          case 0x01: {
            p.readU8(); p.readU8();
            ctx.save();
            ctx.globalAlpha = p.readU8() / 255;
            break;
          }
          case 0x10: {
            const angle = p.readI16LE();
            const stopCount = p.readU8();
            const rad = (angle * Math.PI) / 180;
            const grad = ctx.createLinearGradient(
              width / 2 - Math.cos(rad) * width / 2,
              height / 2 - Math.sin(rad) * height / 2,
              width / 2 + Math.cos(rad) * width / 2,
              height / 2 + Math.sin(rad) * height / 2
            );
            for (let i = 0; i < stopCount; i++) {
              grad.addColorStop(p.readU8() / 255, rgba(p.readU8(), p.readU8(), p.readU8(), p.readU8()));
            }
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, width, height);
            if (firstPaintMs === null) firstPaintMs = performance.now() - t0;
            break;
          }
          case 0x20: {
            const matType = p.readU8(), seed = p.readU32LE(), scale = p.readU16LE() / 256;
            const tint = [p.readU8(), p.readU8(), p.readU8(), p.readU8()];
            drawProceduralMaterial(ctx, width, height, matType, seed, scale, tint);
            break;
          }
          case 0x30: {
            const vcount = p.readVarint();
            let x = 0, y = 0;
            ctx.beginPath();
            for (let i = 0; i < vcount; i++) {
              x += p.readZigzag(); y += p.readZigzag();
              if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.closePath(); ctx.clip();
            break;
          }
          case 0x40: {
            p.readU16LE();
            const codec = p.readU8();
            const pw = p.readU16LE(), ph = p.readU16LE();
            const byteLen = p.readVarint();
            const rawBytes = p.slice(byteLen);
            const mime = codec === 1 ? "image/avif" : "image/webp";
            const bitmap = await createImageBitmap(new Blob([rawBytes], { type: mime }));
            ctx.drawImage(bitmap, 0, 0, pw, ph);
            bitmap.close();
            break;
          }
          case 0x50: {
            const fill = rgba(p.readU8(), p.readU8(), p.readU8(), p.readU8());
            ctx.fillStyle = fill;
            ctx.fill(new Path2D(p.readString()));
            break;
          }
          case 0xff:
            ctx.restore();
            break;
        }
      }

      if (done) break;
    }

    const totalMs = performance.now() - t0;
    this.dispatchEvent(new CustomEvent("pxl-load", {
      detail: { bytes: totalBytes, width, height, firstPaintMs, totalMs }
    }));
  }
}

if (!customElements.get("pxl-img")) {
  customElements.define("pxl-img", PxlImageElement);
}
