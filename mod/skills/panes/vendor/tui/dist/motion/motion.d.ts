import type { Frame } from "../app/frame.js";
/**
 * How far along a transition is, 0 to 1, from how much of its time has passed, 0 to 1.
 * @experimental
 */
type Easing = (progress: number) => number;
/** @experimental */
declare function linear(progress: number): number;
/**
 * Starts slowly and speeds up.
 * @experimental
 */
declare function easeIn(progress: number): number;
/**
 * Starts quickly and slows down: what most things that move in an interface use.
 * @experimental
 */
declare function easeOut(progress: number): number;
/**
 * Speeds up, then slows down.
 * @experimental
 */
declare function easeInOut(progress: number): number;
/** @experimental */
interface SpringOptions {
    /** How hard it pulls toward its target: higher is faster. 170 by default. */
    stiffness?: number;
    /** How much it resists moving: lower overshoots and bounces. 26 by default. */
    damping?: number;
    /** How heavy it is: higher is slower to start and stop. 1 by default. */
    mass?: number;
    /** How close to its target, and how slow, it is when it stops. 0.01 by default. */
    precision?: number;
}
/**
 * A number that springs toward a target: set where it goes with `to`, and call `update` in the
 * view each frame for where it is now. It keeps its speed when the target changes on the way, so
 * it never jumps. While it moves, `update` asks for the next frame, so an app without `fps`
 * draws until it rests.
 * @experimental
 */
declare function createSpring(value?: number, options?: SpringOptions): {
    /** Where it is, as of the last `update`. */
    value: number;
    /** Where it's going. */
    target: number;
    /** How fast it moves, in units a second. */
    velocity: number;
    /** Whether it's on its way, rather than at rest at its target. */
    moving: boolean;
    /** Sends it toward `target`, from where it is, at the speed it has. */
    to(target: number): void;
    /** Puts it at `value` at once, at rest. */
    set(next: number): void;
    /** Moves it to `frame`'s time, and returns where it is. */
    update(frame: Frame): number;
};
/** @experimental */
type Spring = ReturnType<typeof createSpring>;
/** @experimental */
interface TransitionOptions {
    /** How long it takes, in milliseconds. 250 by default. */
    duration?: number;
    /** How it moves over that time. `easeOut` by default. */
    easing?: Easing;
}
/**
 * A number that moves to a target over a set time, on a curve: set where it goes with `to`, and
 * call `update` in the view each frame for where it is now. A new target starts again from where
 * it is. While it moves, `update` asks for the next frame, so an app without `fps` draws until
 * it's there.
 * @experimental
 */
declare function createTransition(value?: number, options?: TransitionOptions): {
    /** Where it is, as of the last `update`. */
    value: number;
    /** Where it's going. */
    target: number;
    /** Whether it's on its way. */
    moving: boolean;
    /** Sends it toward `target`, from where it is now. */
    to(target: number): void;
    /** Puts it at `value` at once. */
    set(next: number): void;
    /** Moves it to `frame`'s time, and returns where it is. */
    update(frame: Frame): number;
};
/** @experimental */
type Transition = ReturnType<typeof createTransition>;
export { createSpring, createTransition, type Easing, easeIn, easeInOut, easeOut, linear, type Spring, type SpringOptions, type Transition, type TransitionOptions, };
