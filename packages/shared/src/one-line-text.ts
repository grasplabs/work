/**
 * Text shown as one line beside what others write, as a pattern: no
 * control characters, no line or paragraph separators, and no bidi
 * controls, which could turn the text around it (a name that reads as
 * someone else's). No tag characters, which hide text beside a letter (an
 * emoji flag that uses them goes too), and no half of a surrogate pair
 * alone (`Cs`): only a well-formed string, checked so because
 * `isWellFormed` is newer than some browsers the web build targets.
 */
export const oneLineText =
  /^[^\p{Cc}\p{Zl}\p{Zp}\p{Bidi_C}\p{Cs}\u{E0000}-\u{E007F}]*$/u;
