import { font } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// A document as a PDF (Export › Save as PDF): the browser's own print of
// the document alone, its title in the serif and its body as the editor
// draws it, with none of the app around it. It is laid out in a frame of
// its own out of sight, which takes the page's stylesheets (Damsko's
// tokens and the editor's styles, so it reads as the page does, in light),
// and the print dialog saves it as a PDF.

const styles = stylex.create({
  // The frame: in the page, so it can print, but never seen or reached.
  frame: {
    position: "fixed",
    insetBlockStart: 0,
    insetInlineStart: 0,
    width: 0,
    height: 0,
    borderWidth: 0,
    opacity: 0,
    pointerEvents: "none",
  },
  // The printed page: a reading column, in the page's sans; its title in the serif.
  article: {
    maxWidth: "42rem",
    marginInline: "auto",
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
  },
  title: {
    margin: 0,
    marginBlockEnd: "1.5rem",
    fontFamily: font.serif,
    fontSize: font.headingLg,
    lineHeight: font.headingLgLine,
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingTitle,
  },
});

/** The paper's own rules: its margins, plain on white, and no dark scheme. */
const PAPER = `@page { margin: 2cm; }
html:root { color-scheme: light !important; }
html, body { margin: 0; background: Canvas; color: CanvasText; }
@media print { a { color: inherit; } }`;

/** How long a stylesheet may take to load before the print goes on without it. */
const STYLE_WAIT_MS = 2000;

/** Waits for `link` to load, or fail, or the wait to end. */
const loaded = async (link: HTMLLinkElement): Promise<void> => {
  // Settles once: loaded, failed, or waited for long enough.
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const done = () => {
    resolve(true);
  };
  link.addEventListener("load", done, { once: true });
  link.addEventListener("error", done, { once: true });
  setTimeout(done, STYLE_WAIT_MS);
  await promise;
};

/** Prints the document titled `title`, whose body the editor draws as `html`. */
export const printDocument = async (
  title: string,
  html: string
): Promise<void> => {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.className = stylex.props(styles.frame).className ?? "";
  document.body.append(frame);
  const paper = frame.contentDocument;
  const view = frame.contentWindow;
  if (paper === null || view === null) {
    frame.remove();
    return;
  }
  paper.title = title;
  // The page's own stylesheets, so its tokens and the editor's styles hold.
  const links: HTMLLinkElement[] = [];
  for (const sheet of document.querySelectorAll<
    HTMLLinkElement | HTMLStyleElement
  >('link[rel="stylesheet"], style')) {
    const copy = paper.importNode(sheet, true);
    if (copy instanceof HTMLLinkElement) {
      links.push(copy);
    }
    paper.head.append(copy);
  }
  const own = paper.createElement("style");
  own.textContent = PAPER;
  paper.head.append(own);
  const article = paper.createElement("article");
  article.className = stylex.props(styles.article).className ?? "";
  const heading = paper.createElement("h1");
  heading.className = stylex.props(styles.title).className ?? "";
  heading.textContent = title;
  const body = paper.createElement("div");
  // What the editor's schema draws: its own elements and escaped text alone.
  body.innerHTML = html;
  article.append(heading, body);
  paper.body.append(article);
  await Promise.all(links.map(loaded));
  await paper.fonts.ready;
  const gone = () => {
    frame.remove();
  };
  view.addEventListener("afterprint", gone, { once: true });
  view.focus();
  view.print();
  // Where the browser says nothing after printing, the frame goes later.
  setTimeout(gone, 60_000);
};
