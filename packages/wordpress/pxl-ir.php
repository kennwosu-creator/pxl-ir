<?php
/**
 * Plugin Name: PXL-IR Progressive Images
 * Description: Drop-in progressive streaming images (.pxlb) via <pxl-img> and the PXL-IR Cloud Proxy.
 * Version: 0.1.0
 * Author: PXL-IR
 * License: MIT
 */

if (!defined("ABSPATH")) {
    exit;
}

define("PXL_IR_PROXY_BASE", "https://pxl-ir-edge.pxl-ir-cdn.workers.dev?url=");

// 1. Load @pxl-ir/element web component as an ES module
add_action("wp_head", function () {
    echo '<script type="module" src="https://unpkg.com/@pxl-ir/element"></script>' . "\n";
});

// 2. Shortcode: [pxl_img src="https://..." alt="Description" loading="lazy"]
add_shortcode("pxl_img", function ($atts) {
    $a = shortcode_atts([
        "src"     => "",
        "alt"     => "",
        "loading" => "lazy",
        "class"   => "",
        "style"   => "width:100%;height:auto;display:block;",
    ], $atts);

    if (empty($a["src"])) {
        return "";
    }

    $proxy_url = PXL_IR_PROXY_BASE . rawurlencode($a["src"]);

    return sprintf(
        '<pxl-img src="%s" alt="%s" loading="%s" class="%s" style="%s"></pxl-img>',
        esc_url($proxy_url),
        esc_attr($a["alt"]),
        esc_attr($a["loading"]),
        esc_attr($a["class"]),
        esc_attr($a["style"])
    );
});

// 3. Optional auto-rewrite filter for post content <img> tags
// Enable by adding: define("PXL_IR_AUTO_REWRITE", true); to wp-config.php
add_filter("the_content", function ($content) {
    if (!defined("PXL_IR_AUTO_REWRITE") || !PXL_IR_AUTO_REWRITE) {
        return $content;
    }

    return preg_replace_callback(
        '/<img\s+([^>]*?)src=["\'](https?:\/\/[^"\']+)["\']([^>]*)>/i',
        function ($m) {
            $url = $m[2];
            $attrs = trim($m[1] . " " . $m[3]);
            $proxy_url = PXL_IR_PROXY_BASE . rawurlencode($url);
            return '<pxl-img src="' . esc_url($proxy_url) . '" ' . $attrs . '></pxl-img>';
        },
        $content
    );
}, 20);