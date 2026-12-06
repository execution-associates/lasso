/**
 * The theme an app draws with unless it's given one. Its colors are the terminal's own palette,
 * so they follow the terminal's light or dark theme. Spread it to change a role:
 * `{ ...defaultTheme, primary: { fg: "#ff5f00", bold: true } }`.
 * @experimental
 */
const defaultTheme = {
    primary: { fg: 6, bold: true },
    success: { fg: 2, bold: true },
    destructive: { fg: 1, bold: true },
    muted: { dim: true },
    highlight: { inverse: true },
    selected: { bold: true },
    code: { fg: 3 },
    link: { fg: 4, underline: true },
    heading: { bold: true },
    border: {},
    match: { fg: 0, bg: 3 },
};
/**
 * One style over another: each of `over`'s settings takes the place of `under`'s.
 * @experimental
 */
function mergeStyles(under, over) {
    return {
        fg: over.fg ?? under.fg,
        bg: over.bg ?? under.bg,
        bold: over.bold ?? under.bold,
        dim: over.dim ?? under.dim,
        italic: over.italic ?? under.italic,
        underline: over.underline ?? under.underline,
        inverse: over.inverse ?? under.inverse,
        strikethrough: over.strikethrough ?? under.strikethrough,
        link: over.link ?? under.link,
    };
}
export { defaultTheme, mergeStyles };
