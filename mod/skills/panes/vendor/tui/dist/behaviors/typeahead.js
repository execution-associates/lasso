/**
 * Finds an item by typing the start of its label. Keys typed within `timeout` milliseconds of
 * each other add up; one letter typed again cycles through the items it starts.
 * @experimental
 */
function search(values, labelOf, current, query) {
    const needle = query.toLowerCase();
    const repeated = needle.length > 1 && [...needle].every((char) => char === needle[0]);
    const prefix = repeated ? needle[0] : needle;
    const at = values.indexOf(current);
    const start = Math.max(0, at);
    // One letter starts after the highlight, so typing it again moves on.
    const offset = prefix.length === 1 && at >= 0 ? 1 : 0;
    for (let step = 0; step < values.length; step++) {
        const value = values[(start + offset + step) % values.length];
        if (labelOf(value).toLowerCase().startsWith(prefix)) {
            return value;
        }
    }
    return null;
}
function createTypeahead(options = {}) {
    const timeout = options.timeout ?? 500;
    const now = options.now ?? (() => Date.now());
    let query = "";
    let last = 0;
    function find(values, labelOf, current, key) {
        if (key.name !== "char" || key.ctrl || key.alt || key.text === " " || !values.length) {
            return null;
        }
        const time = now();
        query = time - last > timeout ? key.text : query + key.text;
        last = time;
        const found = search(values, labelOf, current, query);
        if (found !== null || query.length === 1) {
            return found;
        }
        // Nothing starts with all of it: start over from the last letter.
        query = key.text;
        return search(values, labelOf, current, query);
    }
    function reset() {
        query = "";
        last = 0;
    }
    return { find, reset };
}
export { createTypeahead };
