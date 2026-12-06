type NoThrow<T> = T;
declare const ZERO = 0;
declare const NARROW = 1;
declare const WIDE = 2;
/**
 * Columns a code point takes on its own: 0, 1 or 2. Control characters take 1, because they're
 * drawn as visible symbols. `ambiguousWidth` is how wide East Asian Ambiguous characters are
 * (1, like most terminals and libraries, unless the terminal is set for CJK).
 * @experimental
 */
declare function codePointWidth(codePoint: number, ambiguousWidth?: number): NoThrow<number>;
declare function pointWidth(codePoint: number, ambiguousWidth: number): NoThrow<number>;
/**
 * Whether a code point is an Extended_Pictographic, which a variation selector or a joiner can
 * turn into an emoji.
 * @experimental
 */
declare function isPictographic(codePoint: number): NoThrow<boolean>;
/** @experimental */
declare function isRegionalIndicator(codePoint: number): NoThrow<boolean>;
export { codePointWidth, isPictographic, isRegionalIndicator, NARROW, pointWidth, WIDE, ZERO };
