// JSON text read as it arrives, a piece at a time, handing on the text of
// only the members asked for: a top-level member's whole value, or each
// member of a top-level object, one by one. Everything else is checked
// against JSON's grammar (RFC 8259) as it passes and let go of at once,
// never built into strings or objects: what is held is the piece being
// read and the one value being taken, which `cap` bounds. A value handed on
// is the exact text it was sent as, for the caller to `JSON.parse`, so what
// is taken is read as JSON.parse reads it, and the rest is read as strictly.
//
// connect reads a package's metadata with it (npm.ts): tens of MiB of
// versions, each a few KiB, of which only a few fields are kept. A
// streaming parser package builds every value it reads, a skipped one
// included, and a string whole however long: this holds none of them.

/** What to take: top-level members by name, with the most characters of one value taken. */
export interface Members {
  /** Top-level members whose whole value is taken. */
  readonly whole: ReadonlyMap<string, number>;
  /** Top-level members, each an object, whose members' values are taken one by one. */
  readonly each: ReadonlyMap<string, number>;
}

/**
 * Called for each value taken: the top-level member it is (of), the member
 * it is within that for `each`, and its text, or undefined where it was
 * longer than its cap (it was read, not held).
 */
export type Take = (
  top: string,
  member: string | undefined,
  text: string | undefined
) => void;

/**
 * Called as a top-level member asked for starts, and whether its value is
 * an object (nothing of an `each` member that isn't one is taken): a
 * repeat of a member replaces it, as JSON.parse reads it.
 */
export type Start = (top: string, object: boolean) => void;

/** The most characters of a member's name read, as sent with its quotes: a longer one is no member taken. */
const memberNameCap = 258;

const quote = 0x22;
const backslash = 0x5c;
const openObject = 0x7b;
const closeObject = 0x7d;
const openArray = 0x5b;
const closeArray = 0x5d;
const colon = 0x3a;
const comma = 0x2c;
const minus = 0x2d;
const plus = 0x2b;
const dot = 0x2e;
const zero = 0x30;
const nine = 0x39;

/** What is read next. */
const expectValue = 0;
const expectKeyOrClose = 1;
const expectKey = 2;
const expectColon = 3;
const expectValueOrClose = 4;
const expectCommaOrClose = 5;
const expectEnd = 6;
const inString = 7;
const inEscape = 8;
const inUnicode = 9;
const inNumber = 10;
const inLiteral = 11;

/** Where a number is in its grammar: after a sign, its first `0`, its digits, a dot, a fraction, `e`, the exponent's sign, its digits. */
const afterSign = 0;
const afterZero = 1;
const inInteger = 2;
const afterDot = 3;
const inFraction = 4;
const afterE = 5;
const afterExponentSign = 6;
const inExponent = 7;

const isDigit = (code: number): boolean => code >= zero && code <= nine;

const isSpace = (code: number): boolean =>
  code === 0x20 || code === 0x0a || code === 0x0d || code === 0x09;

const isHex = (code: number): boolean =>
  isDigit(code) ||
  (code >= 0x41 && code <= 0x46) ||
  (code >= 0x61 && code <= 0x66);

/** The escapes JSON has after a backslash, `u` apart: `"`, `\\`, `/`, `b`, `f`, `n`, `r`, `t`. */
const escapes: ReadonlySet<number> = new Set([
  0x22, 0x5c, 0x2f, 0x62, 0x66, 0x6e, 0x72, 0x74,
]);

/** The character at `at` of `text`, as a number: one of the string's UTF-16 code units, or a code point where it starts a pair. */
const codeAt = (text: string, at: number): number => text.codePointAt(at) ?? -1;

/** Maximum container nesting depth allowed (RFC 8259 §9); bounds `#open` against OOM. */
const maxDepth = 128;

/** Maximum top-level (depth-1) object keys allowed; real npm packuments have ~15–30. */
const maxTopKeys = 10_000;

/** Where a number is after its first digit. */
const firstDigit = (code: number): number =>
  code === zero ? afterZero : inInteger;

const literals: ReadonlyMap<number, string> = new Map([
  [0x74, "true"],
  [0x66, "false"],
  [0x6e, "null"],
]);

/** Text being taken: from `start` in the current piece, and the pieces before it. */
interface Taking {
  readonly key: boolean;
  /** How many containers were open where it started. */
  readonly depth: number;
  readonly cap: number;
  start: number;
  pieces: string[];
  length: number;
  over: boolean;
}

const notJson = (why: string): SyntaxError =>
  new SyntaxError(`Not JSON: ${why}`);

export class JsonMembers {
  readonly #members: Members;
  readonly #take: Take;
  readonly #start: Start;
  /** The containers open, innermost last: `{` or `[`. */
  readonly #open: number[] = [];
  #state = expectValue;
  #stringIsKey = false;
  #hexLeft = 0;
  #numberAt = afterSign;
  #literal = "";
  #literalAt = 0;
  /** The top-level member being read, if it is one with a name read. */
  #top: string | undefined;
  /** Number of top-level (depth-1) keys seen so far; bounded by `maxTopKeys`. */
  #topKeys = 0;
  /** Whether that member's value is an object whose members are taken. */
  #inEach = false;
  /** The member of it being read, if its name was read. */
  #member: string | undefined;
  #taking: Taking | undefined;

  constructor(members: Members, take: Take, start: Start) {
    this.#members = members;
    this.#take = take;
    this.#start = start;
  }

  /** Reads `piece`, the text that follows what was read before. */
  write(piece: string): void {
    const { length } = piece;
    if (length === 0) {
      return;
    }
    let at = 0;
    while (at < length) {
      at = this.#step(piece, at);
    }
    const taking = this.#taking;
    if (taking !== undefined && !taking.over) {
      taking.length += length - taking.start;
      if (taking.length > taking.cap) {
        taking.over = true;
        taking.pieces = [];
      } else {
        taking.pieces.push(piece.slice(taking.start));
      }
    }
    if (taking !== undefined) {
      taking.start = 0;
    }
  }

  /** Ends the text: refused unless it was one whole object. */
  end(): void {
    if (this.#state !== expectEnd) {
      throw notJson("cut short");
    }
  }

  /** Reads on from `at` in `piece`: where to read on from. */
  #step(piece: string, from: number): number {
    let at = from;
    const code = codeAt(piece, at);
    switch (this.#state) {
      case inString: {
        // Most of what is read is text in strings: skimmed to its end.
        let next = code;
        while (next !== quote && next !== backslash && next >= 0x20) {
          at += 1;
          if (at === piece.length) {
            return at;
          }
          next = codeAt(piece, at);
        }
        if (next === backslash) {
          this.#state = inEscape;
          return at + 1;
        }
        if (next !== quote) {
          throw notJson("a control character in a string");
        }
        this.#stringEnded(piece, at + 1);
        return at + 1;
      }
      case inEscape: {
        if (code === 0x75) {
          this.#state = inUnicode;
          this.#hexLeft = 4;
        } else if (escapes.has(code)) {
          this.#state = inString;
        } else {
          throw notJson("an unknown escape");
        }
        return at + 1;
      }
      case inUnicode: {
        if (!isHex(code)) {
          throw notJson("an escape that isn't hex");
        }
        this.#hexLeft -= 1;
        if (this.#hexLeft === 0) {
          this.#state = inString;
        }
        return at + 1;
      }
      case inNumber: {
        return this.#number(piece, at, code);
      }
      case inLiteral: {
        if (code !== codeAt(this.#literal, this.#literalAt)) {
          throw notJson("an unknown word");
        }
        this.#literalAt += 1;
        if (this.#literalAt === this.#literal.length) {
          this.#valueEnded(piece, at + 1);
        }
        return at + 1;
      }
      default: {
        if (isSpace(code)) {
          return at + 1;
        }
        return this.#structure(piece, at, code);
      }
    }
  }

  /** A number's next character, `code` at `at`: where to read on from. */
  #number(piece: string, at: number, code: number): number {
    const digit = isDigit(code);
    switch (this.#numberAt) {
      case afterSign: {
        if (!digit) {
          throw notJson("a sign without digits");
        }
        this.#numberAt = firstDigit(code);
        return at + 1;
      }
      case afterDot: {
        if (!digit) {
          throw notJson("a dot without digits");
        }
        this.#numberAt = inFraction;
        return at + 1;
      }
      case afterE: {
        if (code === plus || code === minus) {
          this.#numberAt = afterExponentSign;
          return at + 1;
        }
        if (!digit) {
          throw notJson("an exponent without digits");
        }
        this.#numberAt = inExponent;
        return at + 1;
      }
      case afterExponentSign: {
        if (!digit) {
          throw notJson("an exponent without digits");
        }
        this.#numberAt = inExponent;
        return at + 1;
      }
      default: {
        return this.#numberGoesOn(piece, at, code);
      }
    }
  }

  /** After a whole part of a number, `code` at `at`: it goes on, or has ended. */
  #numberGoesOn(piece: string, at: number, code: number): number {
    const digit = isDigit(code);
    if (digit && this.#numberAt !== afterZero) {
      return at + 1;
    }
    if (
      code === dot &&
      (this.#numberAt === afterZero || this.#numberAt === inInteger)
    ) {
      this.#numberAt = afterDot;
      return at + 1;
    }
    if ((code === 0x65 || code === 0x45) && this.#numberAt !== inExponent) {
      this.#numberAt = afterE;
      return at + 1;
    }
    if (digit) {
      throw notJson("a number with a leading zero");
    }
    // Ended before this character, which is read next as what follows.
    this.#valueEnded(piece, at);
    return at;
  }

  /** What `code` at `at` is between tokens: where to read on from. */
  #structure(piece: string, at: number, code: number): number {
    switch (this.#state) {
      case expectValueOrClose:
      case expectValue: {
        if (this.#state === expectValueOrClose && code === closeArray) {
          return this.#close(piece, at);
        }
        return this.#value(at, code);
      }
      case expectKeyOrClose:
      case expectKey: {
        if (this.#state === expectKeyOrClose && code === closeObject) {
          return this.#close(piece, at);
        }
        return this.#name(at, code);
      }
      case expectColon: {
        if (code !== colon) {
          throw notJson("a name without a colon");
        }
        this.#state = expectValue;
        return at + 1;
      }
      case expectCommaOrClose: {
        return this.#afterValue(piece, at, code);
      }
      default: {
        throw notJson("text after the end");
      }
    }
  }

  /** A member's name starting with `code` at `at`: where to read on from. */
  #name(at: number, code: number): number {
    if (code !== quote) {
      throw notJson("a member without a name");
    }
    const depth = this.#open.length;
    if (depth === 1 || (depth === 2 && this.#inEach)) {
      this.#startTaking(at, true, memberNameCap);
    }
    this.#state = inString;
    this.#stringIsKey = true;
    return at + 1;
  }

  /** `code` at `at` after a value in a container: where to read on from. */
  #afterValue(piece: string, at: number, code: number): number {
    const inner = this.#open.at(-1);
    if (code === comma) {
      this.#state = inner === openObject ? expectKey : expectValue;
      return at + 1;
    }
    if (
      (code === closeObject && inner === openObject) ||
      (code === closeArray && inner === openArray)
    ) {
      return this.#close(piece, at);
    }
    throw notJson("values without a comma");
  }

  /** A value starting with `code` at `at`: where to read on from. */
  #value(at: number, code: number): number {
    if (this.#open.length === 0 && code !== openObject) {
      throw notJson("not an object");
    }
    this.#select(at, code);
    if (code === openObject || code === openArray) {
      if (this.#open.length >= maxDepth) {
        throw notJson("nested too deep");
      }
      this.#open.push(code);
      this.#state = code === openObject ? expectKeyOrClose : expectValueOrClose;
      return at + 1;
    }
    if (code === quote) {
      this.#state = inString;
      this.#stringIsKey = false;
      return at + 1;
    }
    if (code === minus || isDigit(code)) {
      this.#state = inNumber;
      this.#numberAt = code === minus ? afterSign : firstDigit(code);
      return at + 1;
    }
    const literal = literals.get(code);
    if (literal === undefined) {
      throw notJson("an unknown value");
    }
    this.#state = inLiteral;
    this.#literal = literal;
    this.#literalAt = 1;
    return at + 1;
  }

  /** Whether the value starting with `code` at `at` is one taken, or holds those that are. */
  #select(at: number, code: number): void {
    const depth = this.#open.length;
    const top = this.#top;
    if (depth === 1 && top !== undefined) {
      const whole = this.#members.whole.get(top);
      if (whole !== undefined) {
        this.#start(top, code === openObject);
        this.#startTaking(at, false, whole);
      } else if (this.#members.each.has(top)) {
        this.#start(top, code === openObject);
        this.#inEach = code === openObject;
      }
    } else if (
      depth === 2 &&
      this.#inEach &&
      top !== undefined &&
      this.#member !== undefined
    ) {
      this.#startTaking(at, false, this.#members.each.get(top) ?? 0);
    }
  }

  /** The container closing at `at`: where to read on from. */
  #close(piece: string, at: number): number {
    this.#open.pop();
    this.#valueEnded(piece, at + 1);
    return at + 1;
  }

  #startTaking(at: number, key: boolean, cap: number): void {
    this.#taking = {
      key,
      depth: this.#open.length,
      cap,
      start: at,
      pieces: [],
      length: 0,
      over: false,
    };
  }

  /** What was taken, ending before `end` in `piece`: its text, or undefined past its cap. */
  #taken(taking: Taking, piece: string, end: number): string | undefined {
    this.#taking = undefined;
    if (taking.over || taking.length + end - taking.start > taking.cap) {
      return undefined;
    }
    taking.pieces.push(piece.slice(taking.start, end));
    return taking.pieces.join("");
  }

  #stringEnded(piece: string, end: number): void {
    if (!this.#stringIsKey) {
      this.#valueEnded(piece, end);
      return;
    }
    this.#state = expectColon;
    const taking = this.#taking;
    if (taking === undefined || !taking.key) {
      return;
    }
    const text = this.#taken(taking, piece, end);
    // A string already checked as JSON's: without a backslash, its content
    // is the inner slice directly without calling JSON.parse.
    let parsed: unknown;
    if (text !== undefined) {
      parsed = text.includes("\\") ? JSON.parse(text) : text.slice(1, -1);
    }
    const name = typeof parsed === "string" ? parsed : undefined;
    if (this.#open.length === 1) {
      this.#topKeys += 1;
      if (this.#topKeys > maxTopKeys) {
        throw notJson("too many top-level keys");
      }
      this.#top = name;
    } else {
      this.#member = name;
    }
  }

  #valueEnded(piece: string, end: number): void {
    const depth = this.#open.length;
    const taking = this.#taking;
    const top = this.#top;
    if (
      taking !== undefined &&
      !taking.key &&
      taking.depth === depth &&
      top !== undefined
    ) {
      this.#take(
        top,
        depth === 2 ? this.#member : undefined,
        this.#taken(taking, piece, end)
      );
    }
    if (depth === 1) {
      this.#top = undefined;
      this.#inEach = false;
    } else if (depth === 2) {
      this.#member = undefined;
    }
    this.#state = depth === 0 ? expectEnd : expectCommaOrClose;
  }
}
