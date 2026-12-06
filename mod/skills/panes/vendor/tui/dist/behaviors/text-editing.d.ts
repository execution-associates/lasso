import type { Key } from "../terminal/keys.js";
/**
 * A line of text being edited, and where the cursor is in it: a UTF-16 index, always between
 * two characters as people see them.
 * @experimental
 */
interface TextEditingState {
    value: string;
    cursor: number;
}
/** Why an edit happened. @experimental */
type TextEditReason = "input-change" | "cursor";
declare function editText(state: TextEditingState, key: Key): {
    value: string;
    cursor: number;
    reason: TextEditReason;
} | null;
/**
 * Edits a line of text the way a shell does: arrows and Home/End, Alt or Ctrl with the arrows by
 * word, Ctrl+A, Ctrl+E, Ctrl+U, Ctrl+K, Ctrl+W, Alt+Backspace, Alt+D and Ctrl+D. A paste lands
 * whole, with its line breaks as spaces. Null when the key isn't an edit.
 * @experimental
 */
declare function createTextEditing(): {
    edit: typeof editText;
};
export { createTextEditing, type TextEditingState, type TextEditReason };
