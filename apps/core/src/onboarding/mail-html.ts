import { escapeHtml } from "../mail-outbox.ts";

// How the onboarding's mails look (mail-text.ts holds what they say): the
// interview's own start page, as Damsko draws it. Damsko's calm dither
// across the head with Grasp's mark, Stephen's orb, one serif title over
// one sans body, the ink button, and the promises in a card. The pictures
// are the web app's (apps/web/public/mail), from the deployment's own
// address; without one the mail goes without them.
//
// Mail clients keep little of a page, Gmail least: tables for layout,
// every style inline, colours in hex, no stylesheet, no web font that must
// load (Georgia stands in for Geist Serif where it can't), no SVG.

const colour = {
  ground: "#fbfdfc",
  card: "#ffffff",
  border: "#e3e9e6",
  hairline: "#edf1ee",
  ink: "#062d22",
  night: "#03140e",
  primary: "#0b3d2e",
  body: "#2a4436",
  muted: "#55695d",
} as const;

const sans =
  "Geist,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const serif = "'Geist Serif',Georgia,'Times New Roman',serif";

/** What a mail says, in the order it shows. */
export interface MailLayout {
  locale: string;
  /** The deployment's address, where the pictures are; none, none show. */
  origin: string | undefined;
  /** The line a mail list shows after the subject; hidden in the mail. */
  preheader: string;
  title: string;
  /** Stephen's orb over the title. */
  stephen: boolean;
  paragraphs: readonly string[];
  /** The button's words and where it goes. */
  button?: { text: string; href: string };
  /** A small line under the button. */
  note?: string;
  /** A heading and its points, each with its lead, in a card. */
  promises?: {
    heading: string;
    points: readonly (readonly [lead: string, text: string])[];
  };
  /** At the foot: who answers, and who signs. */
  footer: readonly string[];
}

const text = (size: number, height: number, tone: string, extra = "") =>
  `margin:0;font-family:${sans};font-size:${size}px;line-height:${height}px;color:${tone};${extra}`;

const image = (
  origin: string,
  file: string,
  width: number,
  height: number,
  alt: string,
  fluid = false
): string =>
  `<img src="${escapeHtml(`${origin}/mail/${file}`)}" width="${width}" height="${height}" alt="${escapeHtml(alt)}" style="display:block;border:0;outline:none;${fluid ? `width:100%;max-width:${width}px;height:auto` : `width:${width}px;height:${height}px`}">`;

const row = (content: string, style: string): string =>
  `<tr><td style="${style}">${content}</td></tr>`;

/**
 * The button, as a table cell mail clients colour: `href` goes in as
 * given, so the outbox's `{{link}}` slot is filled in (escaped) as the
 * mail is sent.
 */
const buttonOf = ({ text: words, href }: NonNullable<MailLayout["button"]>) =>
  `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto"><tr><td bgcolor="${colour.primary}" style="background:${colour.primary};border:1px solid ${colour.night};border-radius:10px"><a href="${href}" style="display:inline-block;padding:14px 26px;font-family:${sans};font-size:15px;font-weight:600;line-height:20px;color:#ffffff;text-decoration:none;border-radius:10px">${escapeHtml(words)}</a></td></tr></table>`;

const promisesOf = ({
  heading,
  points,
}: NonNullable<MailLayout["promises"]>): string => {
  const items = points
    .map(
      ([lead, words], index) =>
        `<tr><td style="padding:14px 0;${index === 0 ? "" : `border-top:1px solid ${colour.hairline};`}"><p style="${text(14, 22, colour.body)}"><strong style="font-weight:600;color:${colour.ink}">${escapeHtml(lead)}</strong> ${escapeHtml(words)}</p></td></tr>`
    )
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${colour.card}" style="background:${colour.card};border:1px solid ${colour.border};border-radius:16px;padding:22px 24px 8px"><p style="${text(15, 22, colour.ink, "font-weight:600;padding-bottom:4px")}">${escapeHtml(heading)}</p><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${items}</table></td></tr></table>`;
};

/** The whole HTML of a mail laid out as `layout` says. */
export const mailHtml = (layout: MailLayout): string => {
  const { origin } = layout;
  const rows = [
    origin === undefined
      ? row("&nbsp;", "height:48px;font-size:0;line-height:0")
      : row(image(origin, "header.png", 600, 112, "Grasp", true), "padding:0"),
    layout.stephen && origin !== undefined
      ? row(
          `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto"><tr><td>${image(origin, "stephen.png", 96, 96, "")}</td></tr></table>`,
          "padding:0 32px 24px"
        )
      : "",
    row(
      `<h1 style="margin:0;font-family:${serif};font-size:32px;line-height:38px;font-weight:400;letter-spacing:-0.4px;color:${colour.ink}">${escapeHtml(layout.title)}</h1>`,
      "padding:0 32px 16px;text-align:center"
    ),
    ...layout.paragraphs.map((words) =>
      row(
        `<p style="${text(16, 26, colour.body)}">${escapeHtml(words)}</p>`,
        "padding:0 40px 16px;text-align:center"
      )
    ),
    layout.button === undefined
      ? ""
      : row(buttonOf(layout.button), "padding:12px 32px 16px"),
    layout.note === undefined
      ? ""
      : row(
          `<p style="${text(13, 20, colour.muted)}">${escapeHtml(layout.note)}</p>`,
          "padding:0 48px 8px;text-align:center"
        ),
    layout.promises === undefined
      ? ""
      : row(promisesOf(layout.promises), "padding:28px 24px 0"),
    row(
      layout.footer
        .map(
          (words) =>
            `<p style="${text(13, 20, colour.muted, "padding-bottom:4px")}">${escapeHtml(words)}</p>`
        )
        .join(""),
      "padding:36px 40px 40px;text-align:center"
    ),
  ].join("\n");
  return `<!doctype html>
<html lang="${layout.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(layout.title)}</title></head>
<body style="margin:0;padding:0;background:${colour.ground}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(layout.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${colour.ground}" style="background:${colour.ground}"><tr><td align="center" style="padding:0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px">
${rows}
</table>
</td></tr></table>
</body></html>`;
};
