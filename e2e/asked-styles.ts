import type { Page } from "@playwright/test";

/**
 * The styles of `page` that ask what holds `inside` what is in it:
 * `.card:has(…) *`, StyleX's `when.ancestor(":has(…)", marker)`. With the
 * marker round much of the page, the browser works out every style in it
 * again on each popup, letter typed and streamed word. `round` names those
 * markers; `found` is whether the page has any such style, so a change in how
 * StyleX writes them can't pass unseen.
 */
export const askedRound = async (
  page: Page,
  inside: string
): Promise<{ found: boolean; round: string[] }> =>
  await page.evaluate((within) => {
    const css = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .map((rule) => rule.cssText)
      .join("\n");
    const markers = [
      ...css.matchAll(/:where\(\.(?<marker>[\w-]+)[^\s),]*:has\(/gu),
    ].map(({ groups }) => groups?.marker ?? "");
    return {
      found: markers.length > 0,
      round: markers.filter(
        (marker) => document.querySelector(`.${marker} ${within}`) !== null
      ),
    };
  }, inside);
