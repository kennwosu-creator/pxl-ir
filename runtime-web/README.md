# @pxl-ir/element

Drop-in <pxl-img> Web Component for streaming PXL-IR (.pxlb) binary images with progressive Layer 0 paint, lazy loading, accessibility, and automatic fallback.

## Install
``bash
npm install @pxl-ir/element
``n
## Usage
``html
<script type="module" src="[https://unpkg.com/@pxl-ir/element](https://unpkg.com/@pxl-ir/element)"></script>
<pxl-img src="hero.pxlb" alt="Aerial view" fallback="hero.jpg" loading="lazy"></pxl-img>
``n