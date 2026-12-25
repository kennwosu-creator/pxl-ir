"use client";

import React, { useEffect } from "react";

export interface PxlImageProps extends React.HTMLAttributes<HTMLElement> {
  /** Direct .pxlb URL, or a standard image URL when `proxy` is true */
  src: string;
  /** Accessible alt text forwarded to the underlying <pxl-img> / <img> */
  alt: string;
  /** Loading strategy forwarded to <pxl-img> */
  loading?: "lazy" | "eager";
  /** Automatically route `src` through the PXL-IR Cloud Proxy */
  proxy?: boolean;
  /** Override the default cloud proxy base URL */
  proxyBase?: string;
}

declare global {
  namespace JSX {
    interface IntrinsicElements {
      "pxl-img": React.DetailedHTMLProps<
        React.HTMLAttributes<HTMLElement> & {
          src?: string;
          alt?: string;
          loading?: "lazy" | "eager";
        },
        HTMLElement
      >;
    }
  }
}

const DEFAULT_PROXY = "https://pxl-ir.onrender.com/proxy?url=";

export function PxlImage({
  src,
  alt,
  loading = "lazy",
  proxy = false,
  proxyBase = DEFAULT_PROXY,
  ...rest
}: PxlImageProps) {
  useEffect(() => {
    if (typeof window !== "undefined" && !customElements.get("pxl-img")) {
      import("@pxl-ir/element").catch(() => {
        // Fallback is handled gracefully by browser/element
      });
    }
  }, []);

  const resolvedSrc =
    proxy && /^https?:\/\//i.test(src)
      ? `${proxyBase}${encodeURIComponent(src)}`
      : src;

  return (
    <pxl-img
      src={resolvedSrc}
      alt={alt}
      loading={loading}
      {...rest}
    />
  );
}

export default PxlImage;