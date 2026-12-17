import { fontFaces } from "./microsoft-approval-fonts.ts";
import { approvalApps, approvalWords } from "./microsoft-approval-words.ts";
import type { ApprovalApp, Language } from "./microsoft-approval-words.ts";
import { relayHeaders } from "./relay-pages.ts";

// How the Microsoft approval link's pages (./microsoft-approval.ts) are
// drawn: plain HTML and CSS, kin to the onboarding that follows them
// (apps/web/src/onboarding/calm-frame.tsx), with Grasp's mark on top, one
// column, its type (./microsoft-approval-fonts.ts), and light or dark by
// the system's scheme. The values are those of Damsko's Evergreen theme
// (packages/ui/src/styles), written out here: of the design system the
// router carries the fonts alone.

const style = `${fontFaces}
:root {
  color-scheme: light dark;
  --background: light-dark(#fff, oklch(0.17 0.005 260));
  --foreground: light-dark(oklch(0.24 0.014 165), oklch(0.965 0.006 150));
  --body: light-dark(oklch(0.34 0.012 165), oklch(0.88 0.008 155));
  --muted: light-dark(oklch(0.5 0.012 165), oklch(0.7 0.008 158));
  --border: light-dark(oklch(0.29 0.006 260 / 0.1), oklch(0.96 0.003 260 / 0.12));
  --control: light-dark(oklch(0.173 0.006 260 / 0.17), oklch(0.96 0.003 260 / 0.22));
  --ring: light-dark(oklch(0.55 0.125 160), oklch(0.78 0.17 160));
  --approved: light-dark(oklch(0.5 0.12 150), oklch(0.79 0.14 152));
  --refused: light-dark(oklch(0.53 0.12 65), oklch(0.83 0.13 80));
}
* { box-sizing: border-box; margin: 0; }
body { background: var(--background); color: var(--body); font: 400 0.9375rem/1.5rem "Geist", "Geist Fallback", ui-sans-serif, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
header { color: var(--foreground); padding: 1.25rem 2rem; }
header svg { display: block; height: 1.25rem; width: auto; }
main { display: grid; gap: 2.5rem; margin: 0 auto; max-width: 42rem; padding: 4rem 1rem 5rem; text-wrap: pretty; }
h1 { color: var(--foreground); font: 400 2.75rem/3rem "Geist Serif", Georgia, serif; letter-spacing: -0.02em; overflow-wrap: break-word; text-wrap: balance; }
section { display: grid; gap: 1rem; }
ol { border-block: 1px solid var(--border); list-style: none; padding: 0; }
li { align-items: baseline; display: flex; gap: 1rem; justify-content: space-between; padding: 0.875rem 0; }
li + li { border-top: 1px solid var(--border); }
li strong { color: var(--foreground); display: block; font-weight: 500; }
li p, .after { color: var(--muted); font-size: 0.875rem; line-height: 1.25rem; }
li p { padding-top: 0.125rem; }
li b { flex-shrink: 0; font-size: 0.875rem; font-weight: 500; line-height: 1.25rem; }
.approved { color: var(--approved); }
.refused { color: var(--refused); }
.open { color: var(--muted); }
nav { display: flex; flex-wrap: wrap; gap: 0.75rem; }
nav a { align-items: center; border: 1px solid var(--control); border-radius: 999px; color: var(--foreground); display: flex; font-size: 0.875rem; font-weight: 500; justify-content: center; line-height: 1.25rem; min-height: 2.75rem; padding: 0.5rem 1.25rem; text-align: center; text-decoration: none; }
nav a:first-child { background: rgb(40 233 159); border-color: transparent; color: oklch(0.22 0.045 162); }
nav a:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
@media (max-width: 40rem) {
  header { padding: 1.25rem 1rem; }
  main { gap: 2rem; padding: 2rem 1rem 3rem; }
  h1 { font-size: 2rem; line-height: 2.5rem; }
  nav a { flex: 1 1 100%; }
}
`;

/** Grasp's own mark, as apps/web draws it (src/connections/brand-logos.ts). */
const mark = `<svg viewBox="0 0 29.2 24.7" role="img" aria-label="Grasp" fill="currentColor"><path d="M5.73655 0L4.92188 4.55021H26.6572L27.4668 0H5.73655ZM15.1424 6.70117H2.0083L1.19531 11.2497H14.3277L15.1424 6.70117ZM13.9454 13.4023H0.812992L0 17.9509H13.1324L13.9454 13.4023ZM17.5191 6.70117L15.5077 17.9794H20.1365L21.3366 11.2497H23.6982L22.1193 20.1056H2.148L1.33838 24.6524H25.9352L29.1383 6.70117H17.5191Z"/></svg>`;

const htmlEscapes: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** `text`, safe in HTML text and in a quoted attribute. */
const escapeHtml = (text: string): string =>
  text.replaceAll(/[&<>"']/gu, (char) => htmlEscapes[char] ?? char);

/** How an app stands in this pass. */
export type ApprovalStatus = "approved" | "refused" | "open";

export interface ApprovalPage {
  status: number;
  title: string;
  /** Paragraphs under the title. */
  lines: readonly string[];
  /** The apps, as what each is for or how each stands. */
  apps?: "purposes" | ((app: ApprovalApp) => ApprovalStatus);
  /** Paragraphs below the apps. */
  after?: readonly string[];
  /** The first is the one to take. */
  links?: readonly { label: string; href: string }[];
}

const paragraphs = (texts: readonly string[], attributes = ""): string =>
  texts.map((text) => `<p${attributes}>${escapeHtml(text)}</p>`).join("");

const appList = (
  language: Language,
  apps: NonNullable<ApprovalPage["apps"]>
): string => {
  const { appNames, purposes, status } = approvalWords[language];
  const items = approvalApps.map((app) => {
    const name = `<strong>${escapeHtml(appNames[app])}</strong>`;
    if (apps === "purposes") {
      return `<li><div>${name}${paragraphs([purposes[app]])}</div></li>`;
    }
    const stands = apps(app);
    return `<li>${name}<b class="${stands}">${escapeHtml(status[stands])}</b></li>`;
  });
  return `<ol>${items.join("")}</ol>`;
};

/**
 * `page` as the answer to `url`, in `language`: everything in it escaped,
 * with no script, frame or file but this host's fonts, never stored or
 * indexed.
 */
export const approvalPage = (
  url: URL,
  language: Language,
  { status, title, lines, apps, after = [], links = [] }: ApprovalPage
): Response => {
  const nonce = crypto.randomUUID();
  const headers = relayHeaders(url);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("x-robots-tag", "noindex");
  headers.set(
    "content-security-policy",
    `default-src 'none'; style-src 'nonce-${nonce}'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'`
  );
  const heading = escapeHtml(title);
  const list = apps === undefined ? "" : appList(language, apps);
  const below =
    after.length === 0
      ? ""
      : `<section>${paragraphs(after, ' class="after"')}</section>`;
  const ways = links
    .map(
      ({ label, href }) =>
        `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`
    )
    .join("");
  const nav = ways === "" ? "" : `<nav>${ways}</nav>`;
  return new Response(
    `<!doctype html><html lang="${language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${heading}</title><style nonce="${nonce}">${style}</style><header>${mark}</header><main><section><h1>${heading}</h1>${paragraphs(lines)}</section>${list}${below}${nav}</main></html>`,
    { status, headers }
  );
};
