import { runApp } from "../app/app.js";
import { text } from "../app/frame.js";
import { CheckboxGroup } from "../components/checkbox-group.js";
import { Input } from "../components/input.js";
import { Listbox } from "../components/listbox.js";
import { matchesShortcut } from "../terminal/keys.js";
import { pasteFramed, plainOutput, } from "../terminal/terminal.js";
import { isControl, truncate } from "../text/text.js";
const QUESTION = { bold: true };
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
// Milliseconds a spinner's frame shows.
const SPINNER_STEP = 80;
/** A prompt's first line: its mark and question. Returns the column its answer starts at. */
function heading(frame, status, message) {
    const mark = status === "asking" ? "?" : status === "done" ? "✔" : "✖";
    const theme = frame.theme;
    const style = status === "asking" ? theme.primary : status === "done" ? theme.success : theme.destructive;
    const x = text(frame, 0, 0, mark, style);
    return text(frame, x + 1, 0, message, QUESTION) + 1;
}
/** Ctrl+C and Escape: what cancels a prompt. */
function cancels(key) {
    return matchesShortcut(key, "ctrl+c") || key.name === "escape";
}
/** Runs a prompt inline until it's answered or canceled, and leaves its answer on screen. */
function ask(build, options) {
    return new Promise((resolve) => {
        const app = runApp({
            ...build((value) => {
                app.stop();
                resolve(value);
            }),
            output: options.output,
            input: options.input,
        });
    });
}
/**
 * Whether a prompt answers from lines of standard input instead of an interactive app: only when
 * the input, `input` or standard input without one, isn't a terminal. Plain output changes how a
 * prompt draws, never how it reads keys, so a terminal still gets the paste-aware input the
 * components give it.
 */
function readsLines(input) {
    return (input ? input.isTTY : process.stdin.isTTY) !== true;
}
// Answers read from standard input that no prompt has taken yet.
const received = [];
let partial = "";
let closed = false;
let waiting = null;
let listening = false;
const decoder = new TextDecoder();
function deliver(line) {
    if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve(line);
        // Like readline closing: without a prompt waiting, stdin mustn't hold the process open.
        holdStdin(false);
        return;
    }
    received.push(line);
}
function listen() {
    if (listening) {
        return;
    }
    listening = true;
    process.stdin.on("data", (chunk) => {
        partial += decoder.decode(chunk, { stream: true });
        let at = partial.indexOf("\n");
        while (at >= 0) {
            let line = partial.slice(0, at);
            partial = partial.slice(at + 1);
            if (line.endsWith("\r")) {
                line = line.slice(0, -1);
            }
            deliver(line);
            at = partial.indexOf("\n");
        }
    });
    process.stdin.on("end", () => {
        closed = true;
        if (partial) {
            let line = partial;
            partial = "";
            if (line.endsWith("\r")) {
                line = line.slice(0, -1);
            }
            deliver(line);
            return;
        }
        if (waiting) {
            const resolve = waiting;
            waiting = null;
            resolve(null);
        }
    });
    process.stdin.resume();
}
/**
 * Makes standard input hold the process open while an answer is waited for, or stop when none is:
 * a pipe's socket is unref'd so an answered prompt lets the CLI finish. Streams without these,
 * like a terminal or a closed one, are left alone.
 */
function holdStdin(hold) {
    if (hold) {
        process.stdin.resume();
    }
    else {
        process.stdin.pause();
    }
    // A pipe's socket releases the process with ref and unref; pausing is enough for other streams.
    const input = process.stdin;
    try {
        if (typeof input !== "object" || input === null) {
            return;
        }
        if (hold) {
            if ("ref" in input && typeof input.ref === "function") {
                input.ref();
            }
        }
        else if ("unref" in input && typeof input.unref === "function") {
            input.unref();
        }
    }
    catch {
        // A runtime without these methods relies on pausing.
    }
}
const readers = new Map();
/** The next line of an `input` a prompt was given. Such a stream doesn't say when it ends. */
function nextLineOf(input) {
    let reader = readers.get(input);
    if (!reader) {
        const made = { received: [], partial: "", waiting: null };
        reader = made;
        readers.set(input, made);
        const decode = new TextDecoder();
        input.on("data", (chunk) => {
            made.partial += decode.decode(chunk, { stream: true });
            let at = made.partial.indexOf("\n");
            while (at >= 0) {
                let line = made.partial.slice(0, at);
                made.partial = made.partial.slice(at + 1);
                if (line.endsWith("\r")) {
                    line = line.slice(0, -1);
                }
                const resolve = made.waiting;
                if (resolve) {
                    made.waiting = null;
                    input.pause();
                    resolve(line);
                }
                else {
                    made.received.push(line);
                }
                at = made.partial.indexOf("\n");
            }
        });
    }
    const ready = reader.received.shift();
    if (ready !== undefined) {
        return Promise.resolve(ready);
    }
    const waits = reader;
    input.resume();
    return new Promise((resolve) => {
        waits.waiting = (line) => resolve(line);
    });
}
/**
 * The next line of `input` when a prompt was given one, or of standard input, or null once
 * standard input has no more.
 */
function nextLine(input) {
    if (input) {
        return nextLineOf(input);
    }
    if (received.length) {
        return Promise.resolve(received.shift() ?? null);
    }
    if (closed) {
        return Promise.resolve(null);
    }
    listen();
    // A line read unrefs stdin: make it hold the process open again while an answer is waited for.
    holdStdin(true);
    return new Promise((resolve) => {
        waiting = resolve;
    });
}
/**
 * Text as cells draw it: a line never carries a terminal command, C0 and C1 controls included.
 * A tab is a space, C0 gets its control picture, DEL its symbol, and C1 the replacement character,
 * as `pictureOf` draws them in cells.
 */
function shownText(value) {
    let out = "";
    for (const char of value) {
        const code = char.codePointAt(0) ?? 0x20;
        if (!isControl(code)) {
            out += char;
        }
        else if (code === 0x09) {
            out += " ";
        }
        else if (code < 0x20) {
            out += String.fromCodePoint(0x2400 + code);
        }
        else if (code === 0x7f) {
            out += "␡";
        }
        else {
            out += "�";
        }
    }
    return out;
}
/** Ends a prompt that has no answer to read: there is nothing left on standard input. */
function noAnswer(message) {
    process.stderr.write(`No answer to "${shownText(message)}": standard input is closed.\n`);
    process.exit(1);
}
function emit(output, value) {
    if (output) {
        output.write(value);
    }
    else {
        process.stdout.write(value);
    }
}
function writeLine(output, value) {
    emit(output, shownText(value) + "\n");
}
/** A mark before an answer that a person types, which a pipe's answer doesn't echo. */
function answerMark(output) {
    if (process.stdin.isTTY === true) {
        emit(output, "> ");
    }
}
/**
 * Asks a question and reads its answer from standard input: when the output isn't a terminal or
 * the input is a pipe, there is no screen to draw on.
 */
async function textLines(options) {
    writeLine(options.output, `? ${options.message}`);
    while (true) {
        answerMark(options.output);
        // oxlint-disable-next-line no-await-in-loop -- the next answer comes after this one
        const answer = await nextLine(options.input);
        if (answer === null) {
            noAnswer(options.message);
        }
        const value = answer.length ? answer : (options.defaultValue ?? "");
        const problem = options.validate?.(value) ?? "";
        if (problem) {
            writeLine(options.output, problem);
            continue;
        }
        writeLine(options.output, `✔ ${options.message}${value ? ` ${value}` : ""}`);
        return value;
    }
}
/** The item a line names: its label (or value), ignoring case, then its number from 1. */
function itemOf(items, answer) {
    const word = answer.trim();
    if (word.length === 0) {
        return undefined;
    }
    const lower = word.toLowerCase();
    const named = items.find((item) => (item.label || item.value).toLowerCase() === lower || item.value.toLowerCase() === lower);
    if (named) {
        return named;
    }
    if (/^[0-9]+$/.test(word)) {
        return items[Number(word) - 1];
    }
    return undefined;
}
async function selectLines(options) {
    writeLine(options.output, `? ${options.message}`);
    for (let index = 0; index < options.items.length; index++) {
        const item = options.items[index];
        writeLine(options.output, `  ${index + 1}) ${item.label || item.value}`);
    }
    while (true) {
        answerMark(options.output);
        // oxlint-disable-next-line no-await-in-loop -- the next answer comes after this one
        const answer = await nextLine(options.input);
        if (answer === null) {
            noAnswer(options.message);
        }
        const fallback = options.items.find((item) => item.value === options.defaultValue) ?? options.items[0];
        const item = answer.trim().length ? itemOf(options.items, answer) : fallback;
        if (!item) {
            writeLine(options.output, `No item matches "${answer.trim()}".`);
            continue;
        }
        writeLine(options.output, `✔ ${options.message} ${item.label || item.value}`);
        return item.value;
    }
}
/** The values a line picks, from numbers and labels separated by commas or spaces. */
function valuesOf(items, answer) {
    const values = [];
    for (const part of answer.trim().split(/[,\s]+/)) {
        if (!part) {
            continue;
        }
        const item = itemOf(items, part);
        if (!item) {
            return null;
        }
        values.push(item.value);
    }
    return values;
}
async function multiselectLines(options) {
    writeLine(options.output, `? ${options.message}`);
    for (let index = 0; index < options.items.length; index++) {
        const item = options.items[index];
        writeLine(options.output, `  ${index + 1}) ${item.label || item.value}`);
    }
    while (true) {
        answerMark(options.output);
        // oxlint-disable-next-line no-await-in-loop -- the next answer comes after this one
        const answer = await nextLine(options.input);
        if (answer === null) {
            noAnswer(options.message);
        }
        const picked = answer.trim().length
            ? valuesOf(options.items, answer)
            : (options.defaultValues ?? []);
        if (picked === null) {
            writeLine(options.output, `No item matches "${answer.trim()}".`);
            continue;
        }
        if (options.required && picked.length === 0) {
            writeLine(options.output, "Check one at least.");
            continue;
        }
        const labels = options.items
            .filter((item) => picked.includes(item.value))
            .map((item) => item.label || item.value);
        writeLine(options.output, `✔ ${options.message}${labels.length ? ` ${labels.join(", ")}` : ""}`);
        return picked;
    }
}
async function confirmLines(options) {
    const fallback = options.defaultValue ?? true;
    writeLine(options.output, `? ${options.message} (${fallback ? "Y/n" : "y/N"})`);
    while (true) {
        answerMark(options.output);
        // oxlint-disable-next-line no-await-in-loop -- the next answer comes after this one
        const answer = await nextLine(options.input);
        if (answer === null) {
            noAnswer(options.message);
        }
        const word = answer.trim().toLowerCase();
        if (word === "") {
            writeLine(options.output, `✔ ${options.message} ${fallback ? "Yes" : "No"}`);
            return fallback;
        }
        if (word === "y" || word === "yes") {
            writeLine(options.output, `✔ ${options.message} Yes`);
            return true;
        }
        if (word === "n" || word === "no") {
            writeLine(options.output, `✔ ${options.message} No`);
            return false;
        }
        writeLine(options.output, "Answer y or n.");
    }
}
/** @internal The app a text prompt runs, for tests. */
function textPrompt(options, done) {
    let status = "asking";
    let value = "";
    let problem = "";
    const app = {
        rows: 2,
        theme: options.theme,
        view: (frame) => {
            const x = heading(frame, status, options.message);
            if (status !== "asking") {
                text(frame, x, 0, value, frame.theme.muted);
                return;
            }
            Input.Root(frame, {
                id: "answer",
                label: options.message,
                value,
                placeholder: options.placeholder ?? options.defaultValue ?? "",
                onValueChange: (next) => {
                    value = next;
                    problem = "";
                },
                onSubmit: (next) => {
                    const answer = next || (options.defaultValue ?? "");
                    problem = options.validate?.(answer) ?? "";
                    if (!problem) {
                        status = "done";
                        value = answer;
                        done(answer);
                    }
                },
            }, (root) => Input.Field(root, { x, y: 0, columns: Math.max(1, frame.rect.columns - x), rows: 1 }));
            if (problem) {
                text(frame, 2, 1, problem, frame.theme.destructive);
            }
        },
        keys: (key) => {
            if (!cancels(key)) {
                return false;
            }
            status = "canceled";
            value = "";
            done(null);
            return true;
        },
    };
    return app;
}
/**
 * Asks for a line of text below the cursor. Resolves with the answer, or null when it's canceled
 * with Ctrl+C or Escape.
 * @experimental
 */
function textInput(options) {
    if (readsLines(options.input)) {
        return textLines(options);
    }
    return ask((done) => textPrompt(options, done), options);
}
/** @internal The app a select prompt runs, for tests. */
function selectPrompt(options, done) {
    let status = "asking";
    let chosen = "";
    const shown = Math.max(1, Math.min(options.items.length, options.visible ?? 7));
    const app = {
        rows: 1 + shown,
        theme: options.theme,
        view: (frame) => {
            const x = heading(frame, status, options.message);
            if (status !== "asking") {
                text(frame, x, 0, chosen, frame.theme.muted);
                return;
            }
            Listbox.Root(frame, {
                id: "choices",
                label: options.message,
                items: options.items,
                defaultHighlighted: options.defaultValue,
                onValueChange: (value) => {
                    const item = options.items.find((candidate) => candidate.value === value);
                    status = "done";
                    chosen = item?.label || value;
                    done(value);
                },
            }, (root) => Listbox.Content(root, {
                x: 1,
                y: 1,
                columns: Math.max(1, frame.rect.columns - 1),
                rows: shown,
            }));
        },
        keys: (key) => {
            if (!cancels(key)) {
                return false;
            }
            status = "canceled";
            done(null);
            return true;
        },
    };
    return app;
}
/**
 * Asks for one of a list of items below the cursor: the arrow keys and typeahead move, Enter
 * picks. Resolves with the item's value, or null when it's canceled.
 * @experimental
 */
function select(options) {
    if (readsLines(options.input)) {
        return selectLines(options);
    }
    return ask((done) => selectPrompt(options, done), options);
}
/** @internal The app a multiselect prompt runs, for tests. */
function multiselectPrompt(options, done) {
    let status = "asking";
    let chosen = "";
    let problem = false;
    const shown = Math.max(1, Math.min(options.items.length, options.visible ?? 7));
    const app = {
        rows: 1 + shown,
        theme: options.theme,
        view: (frame) => {
            const x = heading(frame, status, options.message);
            if (status !== "asking") {
                text(frame, x, 0, chosen, frame.theme.muted);
                return;
            }
            text(frame, x, 0, problem ? "check one at least" : "space checks · enter submits", problem ? frame.theme.destructive : frame.theme.muted);
            CheckboxGroup.Root(frame, {
                id: "choices",
                label: options.message,
                items: options.items,
                defaultValue: options.defaultValues,
                onValueChange: () => {
                    problem = false;
                },
                onSubmit: (values) => {
                    if (options.required && values.length === 0) {
                        problem = true;
                        return;
                    }
                    status = "done";
                    chosen = options.items
                        .filter((item) => values.includes(item.value))
                        .map((item) => item.label || item.value)
                        .join(", ");
                    done(values);
                },
            }, (root) => CheckboxGroup.Content(root, {
                x: 2,
                y: 1,
                columns: Math.max(1, frame.rect.columns - 2),
                rows: shown,
            }));
        },
        keys: (key) => {
            if (!cancels(key)) {
                return false;
            }
            status = "canceled";
            done(null);
            return true;
        },
    };
    return app;
}
/**
 * Asks for any number of a list of items below the cursor: Space checks one, Enter submits.
 * Resolves with the checked items' values, or null when it's canceled.
 * @experimental
 */
function multiselect(options) {
    if (readsLines(options.input)) {
        return multiselectLines(options);
    }
    return ask((done) => multiselectPrompt(options, done), options);
}
/** @internal The app a confirm prompt runs, for tests. */
function confirmPrompt(options, done) {
    let status = "asking";
    let answer = options.defaultValue ?? true;
    // A letter seen while pastes aren't framed; only a separate Enter takes it.
    let typed = null;
    const app = {
        rows: 1,
        theme: options.theme,
        view: (frame) => {
            const x = heading(frame, status, options.message);
            if (status === "asking") {
                text(frame, x, 0, answer ? "(Y/n)" : "(y/N)", frame.theme.muted);
            }
            else if (status === "done") {
                text(frame, x, 0, answer ? "Yes" : "No", frame.theme.muted);
            }
        },
        keys: (key) => {
            if (cancels(key)) {
                status = "canceled";
                done(null);
                return true;
            }
            const alone = key.alone && !key.ctrl && !key.alt;
            if (!pasteFramed()) {
                // The input terminal can't say where a paste starts, so a lone letter may be pasted:
                // take y or n only when a separate Enter follows it.
                const letter = key.name === "char" && alone;
                const yes = letter && key.text.toLowerCase() === "y";
                const no = letter && key.text.toLowerCase() === "n";
                if (yes || no) {
                    typed = yes;
                    return true;
                }
                if (key.name === "enter" && alone && typed !== null) {
                    answer = typed;
                    status = "done";
                    done(answer);
                    return true;
                }
                return false;
            }
            // A key inside a paste or a burst of input never answers, Enter included.
            const letter = key.name === "char" && alone;
            const yes = letter && key.text.toLowerCase() === "y";
            const no = letter && key.text.toLowerCase() === "n";
            if (!yes && !no && !(key.name === "enter" && alone)) {
                return false;
            }
            if (yes || no) {
                answer = yes;
            }
            status = "done";
            done(answer);
            return true;
        },
    };
    return app;
}
/**
 * Asks a yes or no question below the cursor: y, n, or Enter for the default. Resolves with the
 * answer, or null when it's canceled.
 * @experimental
 */
function confirm(options) {
    if (readsLines(options.input)) {
        return confirmLines(options);
    }
    return ask((done) => confirmPrompt(options, done), options);
}
/**
 * A line below the cursor that shows work going on until it ends: `stop` leaves a ✔ and its
 * message, `fail` a ✖. Ctrl+C meanwhile exits with 130, as a shell's interrupt does. When the
 * output isn't a terminal, only the line it ends with is written.
 * @internal
 */
function liveLine(theme, fps, draw, output, input) {
    let ended = "asking";
    let message = "";
    const stream = output;
    const terminal = !plainOutput(process.env, stream ? stream.isTTY === true : process.stdout.isTTY === true);
    const app = terminal
        ? runApp({
            rows: 1,
            theme,
            fps,
            output,
            input,
            view: (frame) => {
                if (ended === "asking") {
                    draw(frame);
                }
                else if (message) {
                    const x = text(frame, 0, 0, ended === "done" ? "✔" : "✖", ended === "done" ? frame.theme.success : frame.theme.destructive);
                    text(frame, x + 1, 0, message);
                }
            },
            keys: (key) => {
                if (matchesShortcut(key, "ctrl+c")) {
                    app?.exit(130);
                }
                return true;
            },
        })
        : null;
    function end(as, ending) {
        if (ended !== "asking") {
            return;
        }
        ended = as;
        message = ending;
        if (app) {
            app.stop();
        }
        else if (ending) {
            const line = `${as === "done" ? "✔" : "✖"} ${shownText(ending)}\n`;
            if (stream) {
                stream.write(line);
            }
            else {
                process.stdout.write(line);
            }
        }
    }
    return {
        redraw: () => app?.redraw(),
        /** Ends with ✔ and `message`, or without a line when it's empty. */
        stop: (ending = "") => end("done", ending),
        /** Ends with ✖ and `message`. */
        fail: (ending) => end("canceled", ending),
    };
}
/**
 * A spinner and a message below the cursor while work goes on.
 * @experimental
 */
function spinner(options) {
    let label = options.message;
    const line = liveLine(options.theme, 1000 / SPINNER_STEP, (frame) => {
        const step = Math.floor(frame.time / SPINNER_STEP) % SPINNER.length;
        const x = text(frame, 0, 0, SPINNER[step] ?? "", frame.theme.primary);
        text(frame, x + 1, 0, label);
    }, options.output, options.input);
    return {
        /** Changes the message. */
        update: (next) => {
            label = next;
            line.redraw();
        },
        stop: line.stop,
        fail: line.fail,
    };
}
/**
 * A progress bar and a message below the cursor while work goes on.
 * @experimental
 */
function progress(options) {
    let label = options.message;
    let done = 0;
    const line = liveLine(options.theme, 0, (frame) => {
        const share = options.max > 0 ? Math.max(0, Math.min(1, done / options.max)) : 0;
        const percent = `${Math.floor(share * 100)}%`;
        const width = Math.max(0, Math.min(30, frame.rect.columns - percent.length - 12));
        const filled = Math.round(share * width);
        let x = text(frame, 0, 0, "━".repeat(filled), frame.theme.primary);
        x = text(frame, x, 0, "━".repeat(width - filled), frame.theme.muted);
        x = text(frame, x + 1, 0, percent.padStart(4));
        text(frame, x + 1, 0, truncate(label, Math.max(0, frame.rect.columns - x - 1)));
    }, options.output, options.input);
    return {
        /** How much is done, out of `max`, and optionally a new message. */
        update: (value, message = label) => {
            done = value;
            label = message;
            line.redraw();
        },
        stop: line.stop,
        fail: line.fail,
    };
}
export { confirm, confirmPrompt, multiselect, multiselectPrompt, progress, select, selectPrompt, spinner, textInput as text, textPrompt, };
