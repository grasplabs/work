/**
 * What brings a scrollbar back into the product, which hides every bar
 * (apps/web/src/styles.css; areas still scroll): `overflow-scroll` (a bar
 * even when nothing overflows; `overflow-auto` scrolls without one),
 * Tailwind `scrollbar-*` utilities other than `scrollbar-none`, and
 * `::-webkit-scrollbar` or `::scrollbar` selectors; and in a style object,
 * `overflow: "scroll"` and a `scrollbarWidth` other than `none`.
 */
const scrollbarClass =
  /(?:^|[\s:'"`])(?<found>overflow(?:-[xy])?-scroll|scrollbar-(?!none\b)[a-z0-9-]+)(?=$|[\s'"`\]])/u;
const scrollbarSelector = /::-webkit-scrollbar|::scrollbar/u;

/** The styles that set whether an area shows a bar, by whether a value shows one. */
const scrollbarStyles = new Map<string, (value: string) => boolean>([
  ["scrollbarWidth", (value) => value !== "none"],
  ["overflow", (value) => /\bscroll\b/u.test(value)],
  ["overflowX", (value) => value === "scroll"],
  ["overflowY", (value) => value === "scroll"],
]);

/** Whether the style `name: value` shows a scrollbar. */
export const showsScrollbar = (name: string, value: string): boolean =>
  scrollbarStyles.get(name)?.(value) ?? false;

/** What in `text` shows or styles a scrollbar, if anything does. */
export const findScrollbar = (text: string): string | undefined => {
  const found = scrollbarClass.exec(text)?.groups?.found;
  if (found !== undefined) {
    return found;
  }
  return scrollbarSelector.test(text) ? "::-webkit-scrollbar" : undefined;
};
