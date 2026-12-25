import React from "react";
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
            "pxl-img": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement> & {
                src?: string;
                alt?: string;
                loading?: "lazy" | "eager";
            }, HTMLElement>;
        }
    }
}
export declare function PxlImage({ src, alt, loading, proxy, proxyBase, ...rest }: PxlImageProps): React.JSX.Element;
export default PxlImage;
