# @pxl-ir/react

Typed React and Next.js wrapper for **PXL-IR** progressive streaming images.

## Install

```bash
npm install @pxl-ir/react
```

## Usage (Next.js App Router & React)

```tsx
import { PxlImage } from "@pxl-ir/react";

export default function Hero() {
  return <PxlImage alt="Mountain landscape" loading="lazy" proxy src="https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=2400" />;
}
```
