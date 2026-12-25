"use client";
import { jsx as _jsx } from "react/jsx-runtime";
import { useEffect } from "react";
const DEFAULT_PROXY = "https://pxl-ir.onrender.com/proxy?url=";
export function PxlImage({ src, alt, loading = "lazy", proxy = false, proxyBase = DEFAULT_PROXY, ...rest }) {
    useEffect(() => {
        if (typeof window !== "undefined" && !customElements.get("pxl-img")) {
            import("@pxl-ir/element").catch(() => {
                // Fallback is handled gracefully by browser/element
            });
        }
    }, []);
    const resolvedSrc = proxy && /^https?:\/\//i.test(src)
        ? `${proxyBase}${encodeURIComponent(src)}`
        : src;
    return (_jsx("pxl-img", { src: resolvedSrc, alt: alt, loading: loading, ...rest }));
}
export default PxlImage;
