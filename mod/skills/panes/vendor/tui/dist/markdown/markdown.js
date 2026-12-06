import { text } from "../app/frame.js";
import { defaultTheme, mergeStyles } from "../app/theme.js";
import { clusterAt, clusterEnd, clusterWidth, widthOf } from "../text/text.js";
// What a run of text is, as flags: a style is made once for each mix of them.
const STRONG = 1;
const EMPHASIS = 2;
const CODE = 4;
const STRIKE = 8;
const LINK = 16;
const HEADING = 32;
const MUTED = 64;
const ACCENT = 128;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING_LINE = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE_LINE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( {0,12})([-*+]|\d{1,9}[.)])(\s+(.*))?$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const BULLETS = ["•", "◦", "▪"];
// Deeper quotes and list items are laid out as text: hostile input must not exhaust the stack.
const MAX_NESTING = 16;
/** Adds `items` to the end of `list`, one at a time. */
function append(list, items) {
    for (const item of items) {
        list.push(item);
    }
}
/** A list's kind: its bullet, or `.` or `)` after a number. Another kind starts a new list. */
function kindOf(marker) {
    return /\d/.test(marker) ? marker.slice(-1) : marker;
}
/** Splits a table row into its cells, at the pipes that aren't escaped. */
function cellsOf(line) {
    let row = line.trim();
    if (row.startsWith("|")) {
        row = row.slice(1);
    }
    if (row.endsWith("|") && !row.endsWith("\\|")) {
        row = row.slice(0, -1);
    }
    const cells = [];
    let cell = "";
    for (let index = 0; index < row.length; index++) {
        const char = row[index];
        if (char === "\\" && row[index + 1] === "|") {
            cell += "|";
            index++;
        }
        else if (char === "|") {
            cells.push(cell.trim());
            cell = "";
        }
        else {
            cell += char;
        }
    }
    cells.push(cell.trim());
    return cells;
}
function isAlphanumeric(char) {
    return /[\p{L}\p{N}]/u.test(char);
}
/**
 * The inline parts of a paragraph: code spans, strong and emphasis with `*` or `_`, `~~`
 * strikethrough, links and autolinks, and backslash escapes. What doesn't close is text.
 */
function inline(source, flags, out) {
    let plain = "";
    const flush = () => {
        if (plain) {
            out.push({ text: plain, flags });
            plain = "";
        }
    };
    let index = 0;
    while (index < source.length) {
        const char = source[index] ?? "";
        if (char === "\\" && index + 1 < source.length && /[!-/:-@[-`{-~]/.test(source[index + 1])) {
            plain += source[index + 1];
            index += 2;
            continue;
        }
        if (char === "`") {
            let run = 1;
            while (source[index + run] === "`") {
                run++;
            }
            const fence = "`".repeat(run);
            const close = source.indexOf(fence, index + run);
            if (close > 0) {
                flush();
                let code = source.slice(index + run, close);
                if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ")) {
                    code = code.slice(1, -1);
                }
                out.push({ text: code, flags: flags | CODE });
                index = close + run;
                continue;
            }
            plain += fence;
            index += run;
            continue;
        }
        if (char === "*" || char === "_" || char === "~") {
            let run = 1;
            while (source[index + run] === char && run < 3) {
                run++;
            }
            const before = index > 0 ? source[index - 1] : " ";
            const after = source[index + run] ?? " ";
            // `_` inside a word, like snake_case, is text; so is a marker before a space.
            const opens = after.trim() !== "" &&
                !(char === "_" && isAlphanumeric(before)) &&
                !(char === "~" && run !== 2);
            if (opens) {
                const marker = char.repeat(run);
                let close = source.indexOf(marker, index + run);
                while (close > 0) {
                    const inside = source[close - 1];
                    const next = source[close + run] ?? " ";
                    const closes = inside.trim() !== "" &&
                        !(char === "_" && isAlphanumeric(next)) &&
                        source[close + run] !== char;
                    if (closes) {
                        break;
                    }
                    close = source.indexOf(marker, close + 1);
                }
                if (close > 0) {
                    flush();
                    const added = char === "~" ? STRIKE : run === 1 ? EMPHASIS : run === 2 ? STRONG : STRONG | EMPHASIS;
                    inline(source.slice(index + run, close), flags | added, out);
                    index = close + run;
                    continue;
                }
            }
            plain += char.repeat(run);
            index += run;
            continue;
        }
        if (char === "[") {
            const label = source.indexOf("](", index + 1);
            const end = label > 0 ? source.indexOf(")", label + 2) : -1;
            if (label > 0 && end > 0 && !source.slice(index + 1, label).includes("]")) {
                flush();
                const url = source
                    .slice(label + 2, end)
                    .trim()
                    .replace(/\s+"[^"]*"$/, "");
                const title = source.slice(index + 1, label);
                const first = out.length;
                inline(title, flags | LINK, out);
                for (let at = first; at < out.length; at++) {
                    const piece = out[at];
                    if (piece && url && !url.startsWith("#")) {
                        piece.url = url;
                    }
                }
                if (url && url !== title && !url.startsWith("#")) {
                    out.push({ text: ` (${url})`, flags: flags | MUTED });
                }
                index = end + 1;
                continue;
            }
        }
        if (char === "<") {
            const end = source.indexOf(">", index + 1);
            const url = end > 0 ? source.slice(index + 1, end) : "";
            if (/^[a-z][a-z0-9+.-]*:[^\s<>]+$/i.test(url)) {
                flush();
                out.push({ text: url, flags: flags | LINK, url });
                index = end + 1;
                continue;
            }
        }
        plain += char;
        index++;
    }
    flush();
}
/** A paragraph's lines as one text: soft breaks are spaces, a hard break is a line of its own. */
function paragraphs(lines) {
    const parts = [];
    let current = "";
    for (const line of lines) {
        const hard = line.endsWith("  ") || line.endsWith("\\");
        const content = line.trim().replace(/\\$/, "");
        current = current ? `${current} ${content}` : content;
        if (hard) {
            parts.push(current);
            current = "";
        }
    }
    if (current) {
        parts.push(current);
    }
    return parts;
}
/**
 * Turns Markdown into rows of styled text that fit a width, for a chat's messages or a document.
 * It reads what agents write: paragraphs, headings, lists and task lists, quotes, code blocks,
 * tables, rules, and the inline code, strong, emphasis, strikethrough and links in them. A link
 * shows its address after its text. Each source is laid out once for each width it's drawn at.
 * Its styles come from `theme`: pass the frame's, `frame.theme`, to match the app.
 * @experimental
 */
function createMarkdown(styles, theme = defaultTheme) {
    const ids = [];
    const inputs = [];
    const cache = new Map();
    /** A piece's style: its flags', and its link, clickable where the terminal can. */
    function styleOf(flags, url = undefined) {
        const known = ids[flags];
        if (known !== undefined) {
            return url ? styles.style(mergeStyles(inputs[flags] ?? {}, { link: url })) : known;
        }
        let style = {
            bold: (flags & STRONG) !== 0,
            italic: (flags & EMPHASIS) !== 0,
            strikethrough: (flags & STRIKE) !== 0,
        };
        // The theme's roles over what the text is, the most specific last.
        if (flags & HEADING) {
            style = mergeStyles(style, theme.heading);
        }
        if (flags & ACCENT) {
            style = mergeStyles(style, theme.primary);
        }
        if (flags & CODE) {
            style = mergeStyles(style, theme.code);
        }
        if (flags & LINK) {
            style = mergeStyles(style, theme.link);
        }
        if (flags & MUTED) {
            style = mergeStyles(style, theme.muted);
        }
        const id = styles.style(style);
        ids[flags] = id;
        inputs[flags] = style;
        return url ? styles.style(mergeStyles(style, { link: url })) : id;
    }
    /** Lays pieces out in rows `columns` wide, breaking at spaces, or in a word wider than a row. */
    function flow(pieces, columns) {
        const room = Math.max(1, columns);
        const lines = [];
        let line = [];
        let used = 0;
        const add = (value, flags, url) => {
            const style = styleOf(flags, url);
            const last = line[line.length - 1];
            if (last && last.style === style) {
                last.text += value;
            }
            else {
                line.push({ text: value, style });
            }
        };
        const next = () => {
            const last = line[line.length - 1];
            if (last) {
                last.text = last.text.trimEnd();
            }
            lines.push(line.filter((span) => span.text !== ""));
            line = [];
            used = 0;
        };
        for (const piece of pieces) {
            for (const word of piece.text.split(/(\s+)/)) {
                if (!word) {
                    continue;
                }
                if (/^\s+$/.test(word)) {
                    // A space where a row ends is dropped, and none starts a row.
                    if (used > 0 && used + 1 <= room) {
                        add(" ", piece.flags, piece.url);
                        used += 1;
                    }
                    continue;
                }
                const width = widthOf(word);
                if (used + width > room && used > 0) {
                    next();
                }
                if (width <= room) {
                    add(word, piece.flags, piece.url);
                    used += width;
                    continue;
                }
                // Wider than a row: broken between its characters.
                let at = 0;
                while (at < word.length) {
                    const packed = clusterAt(word, at);
                    const end = clusterEnd(packed);
                    const cluster = clusterWidth(packed);
                    if (used + cluster > room && used > 0) {
                        next();
                    }
                    add(word.slice(at, end), piece.flags, piece.url);
                    used += cluster;
                    at = end;
                }
            }
        }
        if (line.length || lines.length === 0) {
            next();
        }
        return lines;
    }
    /** Puts `first` before the first row and `rest` before the others. */
    function prefixed(lines, first, rest) {
        return lines.map((line, index) => [index === 0 ? first : rest, ...line]);
    }
    function table(rows, columns) {
        const count = Math.max(...rows.map((row) => row.length));
        const pieces = rows.map((row, at) => Array.from({ length: count }, (_, column) => {
            const out = [];
            inline(row[column] ?? "", at === 0 ? STRONG : 0, out);
            return out;
        }));
        const widths = Array.from({ length: count }, (_, column) => Math.max(1, ...pieces.map((row) => widthOf(row[column].map((piece) => piece.text).join("")))));
        const room = columns - 3 * (count - 1);
        // Too wide: the widest column gives up a cell at a time, and its cells wrap.
        while (widths.reduce((sum, width) => sum + width, 0) > room) {
            const widest = widths.indexOf(Math.max(...widths));
            if (widths[widest] <= 3) {
                break;
            }
            widths[widest]--;
        }
        const muted = styleOf(MUTED);
        const lines = [];
        pieces.forEach((row, at) => {
            const wrapped = row.map((cell, column) => flow(cell, widths[column]));
            const height = Math.max(...wrapped.map((cell) => cell.length));
            for (let y = 0; y < height; y++) {
                const line = [];
                wrapped.forEach((cell, column) => {
                    if (column > 0) {
                        line.push({ text: " │ ", style: muted });
                    }
                    const spans = cell[y] ?? [];
                    append(line, spans);
                    const used = widthOf(spans.map((span) => span.text).join(""));
                    if (column < count - 1) {
                        line.push({ text: " ".repeat(Math.max(0, widths[column] - used)), style: 0 });
                    }
                });
                lines.push(line);
            }
            if (at === 0) {
                lines.push([{ text: widths.map((width) => "─".repeat(width)).join("─┼─"), style: muted }]);
            }
        });
        return lines;
    }
    function code(lines, columns) {
        const out = [];
        const style = styleOf(CODE);
        for (const line of lines) {
            const expanded = line.replace(/\t/g, "  ");
            if (!expanded) {
                out.push([]);
                continue;
            }
            // Code keeps its spaces: it's broken between characters, never at them.
            let start = 0;
            let used = 0;
            let at = 0;
            while (at < expanded.length) {
                const packed = clusterAt(expanded, at);
                const width = clusterWidth(packed);
                if (used + width > Math.max(1, columns) && used > 0) {
                    out.push([{ text: expanded.slice(start, at), style }]);
                    start = at;
                    used = 0;
                }
                used += width;
                at = clusterEnd(packed);
            }
            out.push([{ text: expanded.slice(start), style }]);
        }
        return out;
    }
    function blocks(source, columns, depth, nesting = depth) {
        const out = [];
        if (nesting >= MAX_NESTING) {
            // Lay the rest out as text, markers and all, so the words still show.
            for (const part of paragraphs(source)) {
                const pieces = [];
                inline(part, 0, pieces);
                append(out, flow(pieces, columns));
            }
            return out;
        }
        // Blocks are a blank row apart; inside a list item, only where the source had a blank line.
        let blank = false;
        const gap = () => {
            if (out.length && (depth === 0 || blank)) {
                out.push([]);
            }
            blank = false;
        };
        let index = 0;
        while (index < source.length) {
            const line = source[index] ?? "";
            if (!line.trim()) {
                blank = true;
                index++;
                continue;
            }
            const fence = FENCE.exec(line);
            if (fence) {
                const marker = fence[1] ?? "";
                const body = [];
                index++;
                while (index < source.length && !(source[index] ?? "").trim().startsWith(marker)) {
                    body.push(source[index] ?? "");
                    index++;
                }
                index++;
                gap();
                append(out, prefixed(code(body, columns - 2), { text: "  ", style: 0 }, { text: "  ", style: 0 }));
                continue;
            }
            const heading = HEADING_LINE.exec(line);
            if (heading) {
                gap();
                const pieces = [];
                inline(heading[2] ?? "", HEADING | ((heading[1] ?? "").length === 1 ? ACCENT : 0), pieces);
                append(out, flow(pieces, columns));
                index++;
                continue;
            }
            if (RULE.test(line)) {
                gap();
                out.push([{ text: "─".repeat(Math.max(1, columns)), style: styleOf(MUTED) }]);
                index++;
                continue;
            }
            if (QUOTE_LINE.test(line)) {
                const body = [];
                while (index < source.length && (source[index] ?? "").trim()) {
                    const quoted = QUOTE_LINE.exec(source[index] ?? "");
                    body.push(quoted ? (quoted[1] ?? "") : (source[index] ?? ""));
                    index++;
                }
                gap();
                const bar = { text: "│ ", style: styleOf(MUTED) };
                const inner = blocks(body, columns - 2, depth, nesting + 1).map((row) => row.map((span) => ({
                    text: span.text,
                    style: span.style === 0 ? styleOf(MUTED) : span.style,
                })));
                append(out, prefixed(inner, bar, bar));
                continue;
            }
            const item = ITEM.exec(line);
            if (item) {
                gap();
                const indent = (item[1] ?? "").length;
                const kind = kindOf(item[2] ?? "");
                const same = (found) => found !== null && (found[1] ?? "").length === indent && kindOf(found[2] ?? "") === kind;
                // The items of one list, each with the lines indented under it.
                while (index < source.length) {
                    const current = ITEM.exec(source[index] ?? "");
                    if (!current || !same(current)) {
                        break;
                    }
                    const ordered = /\d/.test(current[2] ?? "");
                    let content = current[4] ?? "";
                    let marker = ordered ? (current[2] ?? "") : (BULLETS[depth % BULLETS.length] ?? "•");
                    const task = /^\[([ xX])\]\s+/.exec(content);
                    if (task) {
                        marker = (task[1] ?? "") === " " ? "☐" : "☑";
                        content = content.slice((task[0] ?? "").length);
                    }
                    const body = [content];
                    const under = indent + (current[2] ?? "").length + 1;
                    index++;
                    while (index < source.length) {
                        const next = source[index] ?? "";
                        const spaces = next.length - next.trimStart().length;
                        if (next.trim() && spaces < under && (ITEM.test(next) || spaces <= indent)) {
                            break;
                        }
                        if (!next.trim()) {
                            // A blank line ends the list unless an indented line comes after it.
                            const after = source[index + 1] ?? "";
                            if (!after.trim() || after.length - after.trimStart().length < under) {
                                break;
                            }
                        }
                        body.push(next.slice(Math.min(spaces, under)));
                        index++;
                    }
                    const width = widthOf(marker) + 1;
                    const inner = blocks(body, columns - width, depth + 1, nesting + 1);
                    append(out, prefixed(inner, { text: `${marker} `, style: styleOf(MUTED) }, { text: " ".repeat(width), style: 0 }));
                    while (index < source.length && !(source[index] ?? "").trim()) {
                        if (!same(ITEM.exec(source[index + 1] ?? ""))) {
                            break;
                        }
                        index++;
                    }
                }
                continue;
            }
            if (line.includes("|") && TABLE_DIVIDER.test(source[index + 1] ?? "")) {
                const rows = [cellsOf(line)];
                index += 2;
                while (index < source.length &&
                    (source[index] ?? "").includes("|") &&
                    (source[index] ?? "").trim()) {
                    rows.push(cellsOf(source[index] ?? ""));
                    index++;
                }
                gap();
                append(out, table(rows, columns));
                continue;
            }
            // A paragraph: up to a blank line, or a line that starts another block.
            const body = [line];
            index++;
            while (index < source.length) {
                const next = source[index] ?? "";
                if (!next.trim() ||
                    FENCE.test(next) ||
                    HEADING_LINE.test(next) ||
                    QUOTE_LINE.test(next) ||
                    RULE.test(next) ||
                    ITEM.test(next)) {
                    break;
                }
                body.push(next);
                index++;
            }
            gap();
            for (const part of paragraphs(body)) {
                const pieces = [];
                inline(part, 0, pieces);
                append(out, flow(pieces, columns));
            }
        }
        return out;
    }
    return {
        /** The rows `source` takes `columns` wide. Laid out once for each source and width. */
        lines: (source, columns) => {
            const key = `${columns}\n${source}`;
            const known = cache.get(key);
            if (known) {
                return known;
            }
            const lines = blocks(source.replace(/\r\n?/g, "\n").split("\n"), Math.max(4, columns), 0);
            // Old layouts go once there are many: after a resize, every message is laid out again.
            if (cache.size >= 2000) {
                cache.clear();
            }
            cache.set(key, lines);
            return lines;
        },
    };
}
/**
 * Draws rows of styled text in a rect, from row `offset` of them: what `createMarkdown` lays out.
 * @experimental
 */
function drawLines(frame, rect, lines, offset = 0) {
    for (let row = 0; row < rect.rows && offset + row < lines.length; row++) {
        let x = rect.x;
        for (const span of lines[offset + row]) {
            x = text(frame, x, rect.y + row, span.text, span.style, rect);
        }
    }
}
export { createMarkdown, drawLines };
