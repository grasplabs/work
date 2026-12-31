import { pageNestedDocuments } from "@grasp-os/shared/page-frame-names";

// Which markup a page's code may hand the browser (bootstrap.ts says why
// it is read this way). Bundled into the bootstrap, so its intrinsics too
// are taken as the frame starts, before the page's code can replace them.

/* oxlint-disable typescript/unbound-method -- called through the `apply` taken now, as in bootstrap.ts */

const { apply } = Reflect;
const { has } = Set.prototype;
const codeAt = String.prototype.charCodeAt;
const fromCode = String.fromCodePoint;
const { startsWith } = String.prototype;
const markupRefused = new Set([
  ...pageNestedDocuments,
  "frameset",
  "link",
  "meta",
  "base",
]);
const less = 60;
const greater = 62;
const slash = 47;
const colon = 58;
/**
 * Whether `text` names no refused tag: each name a tag of it could have,
 * read as the parsers read it, from a "<" (and an end tag's "/") to a
 * space or control character, "/", ">" or the next "<", each part of a
 * prefixed name on its own.
 */
export const markupAllowed = (text: string): boolean => {
  for (let at = 0; at < text.length; at += 1) {
    if (apply(codeAt, text, [at]) !== less) {
      continue;
    }
    let part = "";
    for (let next = at + 1; ; next += 1) {
      const code = next < text.length ? apply(codeAt, text, [next]) : greater;
      if (
        code <= 32 ||
        code === 127 ||
        code === slash ||
        code === colon ||
        code === less ||
        code === greater
      ) {
        if (
          apply(has, markupRefused, [part]) ||
          apply(startsWith, part, ["!entity"])
        ) {
          return false;
        }
        if (code !== colon && !(code === slash && part === "")) {
          break;
        }
        part = "";
      } else {
        part += fromCode(code >= 65 && code <= 90 ? code + 32 : code);
      }
    }
  }
  return true;
};
