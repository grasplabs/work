import { markdownMaxBytes } from "./plain-text.ts";
import { TooLargeError } from "./too-large.ts";

const encoder = new TextEncoder();

/** Stop reading pages or rows as soon as the document cannot fit. */
export class Markdown {
  #text = "";
  #bytes = 0;

  append(text: string): void {
    if (text.length > markdownMaxBytes - this.#bytes) {
      throw new TooLargeError();
    }
    this.#bytes += encoder.encode(text).byteLength;
    if (this.#bytes > markdownMaxBytes) {
      throw new TooLargeError();
    }
    this.#text += text;
  }

  toString(): string {
    return this.#text;
  }
}
