import { Link } from "@grasp-os/ui/components/link";
import { GlobeIcon, Icon, MailIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import * as logos from "../../connections/brand-logos.ts";
import { BrandGitHub, BrandSlack } from "../../frame/brands.ts";

// Only bundled drawings. Even asking a proxy for a favicon would disclose
// a host chosen by the model before anyone agreed to visit it.
// Put a service before its parent domain (Docs before Google).
const domains: readonly [string, IconData][] = [
  ["github.com", BrandGitHub],
  ["slack.com", BrandSlack],
  ["figma.com", logos.FigmaLogo],
  ["vercel.com", logos.VercelLogo],
  ["ai-sdk.dev", logos.VercelLogo],
  ["stripe.com", logos.StripeLogo],
  ["cloudflare.com", logos.CloudflareLogo],
  ["notion.so", logos.NotionLogo],
  ["notion.site", logos.NotionLogo],
  ["linear.app", logos.LinearLogo],
  ["mail.google.com", logos.GmailLogo],
  ["docs.google.com", logos.GoogleDocsLogo],
  ["sheets.google.com", logos.GoogleSheetsLogo],
  ["calendar.google.com", logos.GoogleCalendarLogo],
  ["gemini.google.com", logos.GeminiLogo],
  ["ai.google.dev", logos.GeminiLogo],
  ["google.com", logos.GoogleLogo],
  ["outlook.office.com", logos.OutlookLogo],
  ["outlook.live.com", logos.OutlookLogo],
  ["microsoft.com", logos.MicrosoftLogo],
  ["hubspot.com", logos.HubSpotLogo],
  ["attio.com", logos.AttioLogo],
  ["atlassian.net", logos.JiraLogo],
  ["jira.com", logos.JiraLogo],
  ["zendesk.com", logos.ZendeskLogo],
  ["sentry.io", logos.SentryLogo],
  ["claude.ai", logos.ClaudeLogo],
  ["anthropic.com", logos.AnthropicLogo],
  ["openai.com", logos.OpenAiLogo],
  ["chatgpt.com", logos.OpenAiLogo],
  ["mistral.ai", logos.MistralLogo],
  ["openrouter.ai", logos.OpenRouterLogo],
  ["canva.com", logos.CanvaLogo],
  ["lemlist.com", logos.LemlistLogo],
  ["sap.com", logos.SapLogo],
  ["perplexity.ai", logos.PerplexityLogo],
  ["deepseek.com", logos.DeepSeekLogo],
  ["joingrasp.com", logos.GraspLogo],
  ["grasp.work", logos.GraspLogo],
];

/** Match the browser’s destination, never the URL’s credentials, path or query. */
export const domainMarkOf = (href: string): IconData | undefined => {
  const url = URL.parse(href);
  if (url?.protocol === "mailto:") {
    return MailIcon;
  }
  if (url?.protocol !== "http:" && url?.protocol !== "https:") {
    return undefined;
  }
  const host = url.hostname.replace(/\.$/u, "");
  return (
    domains.find(
      ([domain]) => host === domain || host.endsWith(`.${domain}`)
    )?.[1] ?? GlobeIcon
  );
};

const styles = stylex.create({
  mark: {
    display: "inline-flex",
    verticalAlign: "-2px",
    marginInlineEnd: space["1"],
    [iconVars.size]: size.sourcesMarkInline,
    [iconVars.stroke]: size.iconStroke,
  },
  prefix: { whiteSpace: "nowrap" },
  quiet: { color: colors.mutedForeground },
});

export const LinkMark = ({ href }: { href: string }) => {
  const icon = domainMarkOf(href);
  return icon === undefined ? null : (
    <span
      aria-hidden="true"
      {...stylex.props(styles.mark, icon === GlobeIcon && styles.quiet)}
    >
      <Icon icon={icon} />
    </span>
  );
};

// A pasted address starts a word. Read the whole candidate before looking
// for mentions, since a path like /@Ann can also look like a pick.
const pastedAddress = /(?<=^|[\s([{"'“‘<])https?:\/\/(?![/\\])[^\s<>"“”‘’]+/giu;
const punctuation = /[.,!?;:'}]/u;

/** Keep balanced delimiters in a title, query or IPv6 host. */
const addressText = (candidate: string): string => {
  let parentheses = 0;
  let brackets = 0;
  for (const char of candidate) {
    if (char === "]") {
      brackets += 1;
    } else if (char === "[") {
      brackets -= 1;
    } else if (char === ")") {
      parentheses += 1;
    } else if (char === "(") {
      parentheses -= 1;
    }
  }
  let end = candidate.length;
  while (end > 0) {
    const last = candidate[end - 1] ?? "";
    if (last === "]" && brackets > 0) {
      brackets -= 1;
    } else if (last === ")" && parentheses > 0) {
      parentheses -= 1;
    } else if (!punctuation.test(last)) {
      break;
    }
    end -= 1;
  }
  return candidate.slice(0, end);
};

/** Only the person's own, visibly written web addresses open directly. */
export const linkedText = (
  text: string,
  plain: (words: string) => ReactNode = (words) => words
): ReactNode => {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const { 0: candidate, index } of text.matchAll(pastedAddress)) {
    const words = addressText(candidate);
    const url = URL.parse(words);
    if (
      url === null ||
      url.username !== "" ||
      url.password !== "" ||
      /[\\\p{Bidi_Control}]/u.test(words)
    ) {
      continue;
    }
    if (index > from) {
      parts.push(plain(text.slice(from, index)));
    }
    // Keep the mark with the scheme even when the rest wraps.
    const prefix = url.protocol.length + 2;
    parts.push(
      <Link
        key={index}
        href={url.href}
        target="_blank"
        rel="noopener noreferrer"
      >
        <span {...stylex.props(styles.prefix)}>
          <LinkMark href={url.href} />
          {words.slice(0, prefix)}
        </span>
        {words.slice(prefix)}
      </Link>
    );
    from = index + words.length;
  }
  if (from === 0) {
    return plain(text);
  }
  if (from < text.length) {
    parts.push(plain(text.slice(from)));
  }
  return parts;
};
