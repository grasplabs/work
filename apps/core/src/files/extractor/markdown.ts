import { markdownMaxBytes } from "./plain-text.ts";
import { TooLargeError } from "./too-large.ts";

const encoder = new TextEncoder();

/** Stop reading pages or rows as soon as the document cannot fit. */
export class Markdown {
  #text = "";
  #remaining: number;

  constructor(limit = markdownMaxBytes) {
    this.#remaining = limit;
  }

  get remaining(): number {
    return this.#remaining;
  }

  append(text: string): void {
    if (text.length > this.#remaining) {
      throw new TooLargeError();
    }
    this.#remaining -= encoder.encode(text).byteLength;
    if (this.#remaining < 0) {
      throw new TooLargeError();
    }
    this.#text += text;
  }

  toString(): string {
    return this.#text;
  }
}
