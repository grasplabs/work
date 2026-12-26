import { Heading } from "@grasp-os/ui/components/heading";
import { Icon } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { GraspMark } from "../frame/grasp-mark.ts";
import { UiWords } from "../frame/ui-words.tsx";
import { escapedLine, oneLine } from "../markdown-text.ts";

// What every export in Grasp can become, by the person's choice: a
// Markdown file, or a PDF. A PDF is made by the browser's own print dialog
// (Save as PDF), from the Markdown set as an A4 page in the brand's hand,
// as in the prototype (`lib/export-file.ts`, `lib/report.ts`): the Grasp
// mark at its head, the sans for the text, the title as a page's title, the
// Markdown's first two levels of heading in the serif (plain-markdown.tsx), and
// the light theme, which is what paper takes (the theme's dark is for the
// screen only). No PDF is drawn in the app itself.
//
// The page to print is a frame of this origin, so it keeps this page's
// Content Security Policy: no inline script or style. Its look comes from
// the app's own stylesheets, linked again inside it, and its text is
// rendered by React from here, as safely as an answer in the chat
// (`PlainMarkdown`: no raw HTML, safe links only, no images).

export type ExportFormat = "md" | "pdf";

const styles = stylex.create({
  // A4 with the prototype's margins (`@page export` in styles.css), its
  // colours printed as they are.
  page: {
    page: "export",
    printColorAdjust: "exact",
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    backgroundColor: colors.card,
    color: colors.foreground,
    fontFamily: font.sans,
    // The body size and line of Damsko's Markdown, as a note reads on screen.
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    fontWeight: font.weightMedium,
  },
  // The frame the page is printed from: there, never seen.
  frame: {
    position: "fixed",
    top: 0,
    left: 0,
    width: 0,
    height: 0,
    opacity: 0,
    pointerEvents: "none",
  },
});

export interface ExportFile {
  /** The file's name without its extension: "pricing". */
  name: string;
  /** Its title: the PDF's heading, and the name the print dialog offers. */
  title: string;
  /** The Markdown, made when the person asks for it. */
  markdown: () => string;
}

/** Characters a file name can't hold on some system, and runs of space. */
const unsafeInFileName = /[\s"*/:<>?\\|]+/gu;

/** The name `title` downloads under, made safe for a file; `unnamed` where nothing is left of it. */
export const fileNameOf = (title: string, unnamed: string): string =>
  title
    .replaceAll(unsafeInFileName, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 80) || unnamed;

/** How long a download's address is kept: some browsers read the file only after the click returns. */
const downloadKeptMs = 60_000;

/** Saves `file` as `fileName` in the person's downloads. */
export const downloadFile = (fileName: string, file: Blob): void => {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  // Let go once the browser surely has it, as FileSaver.js does.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, downloadKeptMs);
};

/** Saves `text` as `fileName` in the person's downloads. */
export const downloadText = (
  fileName: string,
  text: string,
  type: string
): void => {
  downloadFile(fileName, new Blob([text], { type }));
};

/**
 * A Markdown file's frontmatter, from its first line's `---` to the next
 * line that is one. A line is anything up to a line feed: `.` would stop
 * at U+2028 and U+2029, which a name in it may hold.
 */
const frontmatter = /^---\r?\n(?:[^\n]*\n)*?---(?:\r?\n|$)/u;

/**
 * `markdown` without its frontmatter, which only the file needs: a
 * brain note's export opens with one (brain/brain-markdown.ts), which the
 * printed page leaves out.
 */
export const withoutFrontmatter = (markdown: string): string =>
  markdown.replace(frontmatter, "");

/** A backslash and what it escapes, as Markdown writes a character it would read as syntax. */
const escaped = /\\(?<character>[!-/:-@[-`{-~])/gu;

/**
 * `body` without a first `# heading` that only repeats `title`, its escapes
 * undone to compare, or written as an export writes it (markdown-text.ts:
 * an address in it is encoded, not escaped); any other first line stays as written.
 */
export const withoutTitleLine = (body: string, title: string): string => {
  const [first = "", ...rest] = body.split("\n");
  const heading = oneLine(first);
  return heading.replaceAll(escaped, "$<character>") ===
    `# ${oneLine(title)}` || heading === `# ${escapedLine(title)}`
    ? rest.join("\n").trim()
    : body;
};

/**
 * The page an export prints, on A4: the Grasp mark and name at its head,
 * as the prototype's report opens, then its title and its Markdown. The name is the product's, never translated.
 */
const PrintPage = ({
  title,
  children,
}: {
  title: string;
  /** Its Markdown, drawn. */
  children: ReactNode;
}) => (
  <main {...stylex.props(styles.page)}>
    <header {...stylex.props(styles.head)}>
      <Icon icon={GraspMark} />
      Grasp
    </header>
    <Heading level={1}>{title}</Heading>
    {children}
  </main>
);

/** How long the page waits for its stylesheets and font before it prints anyway. */
const styledWithinMs = 5000;

/** Waits for `work`, but no longer than `styledWithinMs`. */
const withinTime = async (work: Promise<unknown>): Promise<void> => {
  const late = Promise.withResolvers<boolean>();
  const timer = setTimeout(() => {
    late.resolve(false);
  }, styledWithinMs);
  await Promise.race([work, late.promise]);
  clearTimeout(timer);
};

/** Resolves when `target` fires `event`, or after `styledWithinMs`. */
const eventOrTimeout = async (
  target: EventTarget,
  event: string
): Promise<void> => {
  const fired = Promise.withResolvers<boolean>();
  target.addEventListener(
    event,
    () => {
      fired.resolve(true);
    },
    { once: true }
  );
  await withinTime(fired.promise);
};

/** The page being printed, if one is: one at a time. */
let printing: { remove: () => void } | undefined;

/**
 * Opens the print dialog for `file` as an A4 page, where the person saves
 * it as a PDF. The frame it prints from goes once the dialog closes, or,
 * where a browser never says so, when this page has the focus again; the
 * focus goes back to where it was.
 */
export const printAsPdf = async (
  file: ExportFile,
  locale: string
): Promise<void> => {
  // Its Markdown parser (react-markdown, GFM) is loaded only now: every
  // export menu is on a page that otherwise never parses Markdown so.
  const { PlainMarkdown } = await import("./plain-markdown.tsx");
  printing?.remove();
  const returnFocus =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : undefined;
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.title = file.title;
  const { className = "" } = stylex.props(styles.frame);
  frame.className = className;
  // Some browsers replace the frame's first empty page with another as it
  // loads: what is written into it waits for that.
  const loaded = eventOrTimeout(frame, "load");
  document.body.append(frame);
  if (frame.contentDocument?.readyState !== "complete") {
    await loaded;
  }
  const view = frame.contentWindow;
  const page = frame.contentDocument;
  if (view === null || page === null) {
    frame.remove();
    return;
  }
  page.documentElement.lang = locale;
  page.title = file.title;
  const links = [
    ...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  ].map((link) => {
    const copy = page.createElement("link");
    copy.rel = "stylesheet";
    copy.href = link.href;
    page.head.append(copy);
    return copy;
  });
  const root = createRoot(page.body);
  let removed = false;
  const remove = (): void => {
    if (removed) {
      return;
    }
    removed = true;
    window.removeEventListener("focus", remove);
    root.unmount();
    frame.remove();
    if (printing?.remove === remove) {
      printing = undefined;
    }
    returnFocus?.focus();
  };
  printing = { remove };
  flushSync(() => {
    root.render(
      // In the page's language: the words Damsko's parts say themselves too.
      <I18nProvider i18n={i18n}>
        <UiWords>
          <PrintPage title={file.title}>
            <PlainMarkdown
              text={withoutTitleLine(
                withoutFrontmatter(file.markdown()).trimStart(),
                file.title
              )}
            />
          </PrintPage>
        </UiWords>
      </I18nProvider>
    );
  });
  await Promise.all(
    links.map(async (link) => {
      await eventOrTimeout(link, "load");
    })
  );
  // Laid out, so the page asks for the sans and the title's serif (Damsko's
  // Geist and Geist Serif); then both, or the PDF falls back to the
  // system's fonts.
  page.body.getBoundingClientRect();
  await withinTime(
    Promise.all([
      page.fonts.load('1em "Geist"'),
      page.fonts.load('1em "Geist Serif"'),
    ])
  );
  await withinTime(page.fonts.ready);
  if (removed) {
    return;
  }
  view.addEventListener("afterprint", remove, { once: true });
  view.focus();
  view.print();
  window.addEventListener("focus", remove, { once: true });
};

/** Exports `file` as the person chose: a Markdown file, or a PDF to save. */
export const exportAs = async (
  file: ExportFile,
  format: ExportFormat,
  locale: string
): Promise<void> => {
  if (format === "md") {
    // Loaded only now, as the printed page's parser is.
    const { stillMarkdown } = await import("./still-markdown.ts");
    downloadText(
      `${file.name}.md`,
      stillMarkdown(file.markdown()),
      "text/markdown;charset=utf-8"
    );
    return;
  }
  await printAsPdf(file, locale);
};
