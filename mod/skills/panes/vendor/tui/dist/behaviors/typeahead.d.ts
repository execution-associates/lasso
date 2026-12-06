import type { Key } from "../terminal/keys.js";
declare function createTypeahead(options?: {
    timeout?: number;
    now?: () => number;
}): {
    find: (values: readonly string[], labelOf: (value: string) => string, current: string, key: Key) => string | null;
    reset: () => void;
};
export { createTypeahead };
