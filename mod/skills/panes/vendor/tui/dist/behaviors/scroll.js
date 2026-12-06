/**
 * The offset that shows row `index` in a view `rows` tall, moving `offset` as little as it can.
 * @experimental
 */
function scrollIntoView(offset, index, rows, total) {
    const most = Math.max(0, total - rows);
    let next = offset;
    if (index < next) {
        next = index;
    }
    else if (index >= next + rows) {
        next = index - rows + 1;
    }
    return Math.max(0, Math.min(most, next));
}
/**
 * Where a key scrolls a view: arrows by a row, the page keys by a page, Home and End to the ends.
 * Null when the key doesn't scroll it.
 * @experimental
 */
function scrollByKey(offset, key, rows, total) {
    const most = Math.max(0, total - rows);
    const page = Math.max(1, rows - 1);
    let next = offset;
    if (key.name === "down" || (key.ctrl && key.name === "char" && key.text === "n")) {
        next += 1;
    }
    else if (key.name === "up" || (key.ctrl && key.name === "char" && key.text === "p")) {
        next -= 1;
    }
    else if (key.name === "pagedown" || (key.name === "char" && key.text === " " && !key.ctrl)) {
        next += page;
    }
    else if (key.name === "pageup") {
        next -= page;
    }
    else if (key.name === "home") {
        next = 0;
    }
    else if (key.name === "end") {
        next = most;
    }
    else {
        return null;
    }
    return Math.max(0, Math.min(most, next));
}
export { scrollByKey, scrollIntoView };
