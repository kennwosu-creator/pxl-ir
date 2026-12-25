# PXL-IR

A semantic, chunk-streamable binary image format (`.pxlb`) with a drop-in `<pxl-img>` Web Component and Node.js cloud auto-compiler.

## Slow 4G Benchmark Results
Tested on a real 4.64 MB (2560x1580) aerial photograph over Chrome DevTools **Slow 4G**:
- **Original size:** 4,635,299 bytes
- **Compiled `.pxlb`:** 865,173 bytes (81.3% smaller before AVIF/resize pass)
- **Layer 0 First Visual Paint:** `601.90 ms` (down from `10,214.80 ms` — **17× faster**)
- **Total Load Time:** `5,522.00 ms` (down from `10,283.80 ms` after removing duplicate fetch)

## Project Components
- `compiler/pxl-compiler.ts` — Core binary emitter prototype
- `compiler/pxlc.ts` — `.pxl` text lexer, recursive-descent parser & CLI
- `decoder-wasm/` — Rust `.pxlb` decoder (CLI / WASM prep)
- `cloud-api/server.ts` — Express + Sharp `POST /compile` auto-compiler API
- `runtime-web/pxl-img.js` — Drop-in `<pxl-img>` Web Component with `ReadableStream`
- `runtime-web/index.html` — Interactive opcode log & progressive replay viewer
- `runtime-web/demo-tag.html` — Benchmark page

## Quick Usage
```html
<script type="module" src="runtime-web/pxl-img.js"></script>
<pxl-img
  src="compiled.pxlb"
  alt="Aerial neighborhood view"
  fallback="original.jpg"
  loading="lazy">
</pxl-img>
```
