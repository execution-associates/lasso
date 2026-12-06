const BOLD = 1;
const DIM = 2;
const ITALIC = 4;
const UNDERLINE = 8;
const INVERSE = 16;
const STRIKETHROUGH = 32;
const DEFAULT_COLOR = -1;
const RGB = 0x1000000;
// A style id with this bit has its two colors in it, 5 bits a channel: see `rgb`.
const PACKED = 0x80000000;
/** A color of 5 bits a channel, `0bRRRRRGGGGGBBBBB`, as `0xrrggbb`. */
function unpack(value) {
    const red = (value >> 10) & 0x1f;
    const green = (value >> 5) & 0x1f;
    const blue = value & 0x1f;
    return ((((red << 3) | (red >> 2)) << 16) |
        (((green << 3) | (green >> 2)) << 8) |
        (blue << 3) |
        (blue >> 2));
}
/** A packed style id's color, `0xrrggbb`: its text's, or its background's. */
function packedColor(id, background) {
    return unpack(background ? id & 0x7fff : (id >>> 15) & 0x7fff);
}
/** A hex digit's value, or -1. */
function hexDigit(code) {
    if (code >= 0x30 && code <= 0x39) {
        return code - 0x30;
    }
    if (code >= 0x61 && code <= 0x66) {
        return code - 0x57;
    }
    if (code >= 0x41 && code <= 0x46) {
        return code - 0x37;
    }
    return -1;
}
/** A color as a number: -1 for the default, a palette index, or `RGB` with the color in it. */
function colorOf(color) {
    if (color === undefined || color === "default") {
        return DEFAULT_COLOR;
    }
    if (typeof color === "number") {
        return Math.max(0, Math.min(255, color | 0));
    }
    if (color.length !== 7) {
        return DEFAULT_COLOR;
    }
    let value = 0;
    for (let index = 1; index < 7; index++) {
        const digit = hexDigit(color.charCodeAt(index));
        if (digit < 0) {
            return DEFAULT_COLOR;
        }
        value = value * 16 + digit;
    }
    return RGB | value;
}
/** A channel's 8 bits, the low ones of `value`, as one of 32 levels. */
function level(value, threshold) {
    return Math.min(31, Math.floor(((value & 0xff) * 31) / 255 + threshold));
}
/**
 * The style of two colors, each `0xrrggbb`, kept in the id itself at 32 levels a channel: for
 * colors that change every frame, like a shader's, since it never adds a style. Each color's
 * channels round up from its threshold, 0 to 1, of the way between two levels: 0.5, the
 * default, rounds to the nearest, and a dither varies it from cell to cell.
 */
function rgb(fg, bg, fgThreshold = 0.5, bgThreshold = 0.5) {
    return ((PACKED |
        (level(fg >> 16, fgThreshold) << 25) |
        (level(fg >> 8, fgThreshold) << 20) |
        (level(fg, fgThreshold) << 15) |
        (level(bg >> 16, bgThreshold) << 10) |
        (level(bg >> 8, bgThreshold) << 5) |
        level(bg, bgThreshold)) >>>
        0);
}
/**
 * Every style a program draws with, each kept once: cells hold a style's id, and the renderer
 * writes a style only where it changes. Style 0 is the terminal's default. Asking for a style it
 * has allocates nothing, so a view can ask for its styles every frame.
 * @experimental
 */
function createStyles() {
    const foregrounds = [DEFAULT_COLOR];
    const backgrounds = [DEFAULT_COLOR];
    const attributes = [0];
    /** Each style's link, or "". */
    const links = [""];
    // The links styles have, by their URL: a link's number picks its styles' table.
    const linkIds = new Map([["", 0]]);
    const linkUrls = [""];
    // The ids, in a table for each set of attributes, by the two colors.
    const tables = [new Map([[0, 0]])];
    function linkOf(url) {
        if (!url) {
            return 0;
        }
        const known = linkIds.get(url);
        if (known !== undefined) {
            return known;
        }
        // Control characters would end the link's escape sequence early: they're left out.
        let clean = "";
        for (let index = 0; index < url.length; index++) {
            const code = url.charCodeAt(index);
            if (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code < 0xa0)) {
                clean += url[index] ?? "";
            }
        }
        const id = linkUrls.length;
        linkUrls.push(clean);
        linkIds.set(url, id);
        return id;
    }
    function idOf(fg, bg, attrs, link = 0) {
        const slot = attrs + link * 64;
        let table = tables[slot];
        if (!table) {
            table = new Map();
            tables[slot] = table;
        }
        // Each color is below 2^25 once one is added: the two fit in a number exactly.
        const key = (fg + 1) * 0x4000000 + (bg + 1);
        const known = table.get(key);
        if (known !== undefined) {
            return known;
        }
        const id = foregrounds.length;
        foregrounds.push(fg);
        backgrounds.push(bg);
        attributes.push(attrs);
        links.push(linkUrls[link] ?? "");
        table.set(key, id);
        return id;
    }
    function style(input) {
        const attrs = (input.bold ? BOLD : 0) |
            (input.dim ? DIM : 0) |
            (input.italic ? ITALIC : 0) |
            (input.underline ? UNDERLINE : 0) |
            (input.inverse ? INVERSE : 0) |
            (input.strikethrough ? STRIKETHROUGH : 0);
        return idOf(colorOf(input.fg), colorOf(input.bg), attrs, linkOf(input.link));
    }
    /**
     * The style of two colors and nothing else, each `0xrrggbb` or -1 for the terminal's default:
     * what a canvas draws each cell with, without a style to read.
     */
    function colors(fg, bg) {
        return idOf(fg < 0 ? DEFAULT_COLOR : RGB | (fg & 0xffffff), bg < 0 ? DEFAULT_COLOR : RGB | (bg & 0xffffff), 0);
    }
    return { attributes, backgrounds, colors, foregrounds, links, rgb, style };
}
export { BOLD, createStyles, DEFAULT_COLOR, DIM, INVERSE, ITALIC, PACKED, packedColor, RGB, STRIKETHROUGH, UNDERLINE, };
