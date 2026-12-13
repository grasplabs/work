import type { ResearchContent } from "@grasp-os/shared/interview-lab";
import { Badge } from "@grasp-os/ui/components/badge";
import { Heading } from "@grasp-os/ui/components/heading";
import type { HeadingSize } from "@grasp-os/ui/components/heading";
import { Link } from "@grasp-os/ui/components/link";
import { Separator } from "@grasp-os/ui/components/separator";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowLeftIcon, Icon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  radius,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect } from "react";
import type { ReactNode } from "react";

import { GraspLogo } from "../../web/src/connections/brand-logos.ts";
import { LightDarkButton } from "../../web/src/frame/light-dark-button.tsx";
import { DitherOver } from "../../web/src/interview/frame.tsx";
import { LanguagePicker } from "../../web/src/onboarding/language-picker.tsx";
import { follow, reachedByMove } from "./router.ts";
import { paragraphsOf } from "./routes.ts";
import { kindWords } from "./words.ts";

// The portal's frame: Grasp's mark and the site's name at the top start,
// the language and light or dark at the top end, as on the interview's own
// screens (the same light or dark choice); one readable column; and a footer with the pages about the
// research itself. The page scrolls as a document, so it prints as one.

/** The name of the site. A name, the same in every language. */
export const siteName = "Grasp Research";
const siteWord = "Research";

const PRINT = "@media print";

const styles = stylex.create({
  meta: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  site: {
    display: "flex",
    flexDirection: "column",
    minHeight: "100svh",
    backgroundColor: colors.background,
    color: colors.bodyForeground,
  },
  bar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    minHeight: { default: "4rem", [media.sm]: "5rem" },
    paddingInline: { default: space["4"], [media.sm]: space["10"] },
  },
  brand: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    [iconVars.size]: "21px",
    fontFamily: font.sans,
    textDecorationLine: "none",
  },
  tools: { display: "flex", alignItems: "center", gap: space["1"] },
  main: {
    display: "flex",
    flexDirection: "column",
    gap: { default: space["10"], [media.sm]: space["16"] },
    flexGrow: 1,
    width: "100%",
    maxWidth: "64rem",
    marginInline: "auto",
    boxSizing: "border-box",
    paddingInline: { default: space["4"], [media.sm]: space["10"] },
    paddingBlock: { default: space["6"], [media.sm]: space["10"] },
  },
  footer: {
    display: { default: "flex", [PRINT]: "none" },
    flexDirection: "column",
    gap: space["6"],
    width: "100%",
    maxWidth: "64rem",
    marginInline: "auto",
    boxSizing: "border-box",
    paddingInline: { default: space["4"], [media.sm]: space["10"] },
    paddingBlockEnd: space["10"],
  },
  links: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: space["6"],
    rowGap: space["3"],
  },
  // A surface with the interview's calm dither falling over it.
  hero: {
    position: "relative",
    isolation: "isolate",
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["4"],
    borderRadius: radius.xl,
    borderWidth: sizes.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    padding: { default: space["6"], [media.sm]: space["12"] },
  },
  heroWords: {
    position: "relative",
    zIndex: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["4"],
    maxWidth: "40rem",
  },
  section: { display: "flex", flexDirection: "column", gap: space["6"] },
  prose: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    maxWidth: "40rem",
  },
});

/** A link to another page of the portal, kept inside it. */
export const PageLink = ({
  to,
  variant = "plain",
  children,
}: {
  to: string;
  variant?: "plain" | "underline";
  children: ReactNode;
}) => (
  <Link href={to} variant={variant} onClick={follow}>
    {children}
  </Link>
);

/** The page's one title: named in the tab, and where focus lands after a move to it. */
export const PageTitle = ({
  children,
  size = "lg",
}: {
  children: string;
  size?: HeadingSize;
}) => {
  useEffect(() => {
    document.title = `${children} · ${siteName}`;
  }, [children]);
  return (
    <Heading
      level={1}
      size={size}
      tabIndex={-1}
      ref={(node) => {
        if (node !== null && reachedByMove()) {
          node.focus();
        }
      }}
    >
      {children}
    </Heading>
  );
};

/** The opening of a page: its eyebrow, title and lead on the calm dither. */
export const Hero = ({ children }: { children: ReactNode }) => (
  <section {...stylex.props(styles.hero)}>
    <DitherOver />
    <div {...stylex.props(styles.heroWords)}>{children}</div>
  </section>
);

/** A part of a page under its own title. */
export const Section = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) => (
  <section {...stylex.props(styles.section)}>
    <Heading level={2}>{title}</Heading>
    {children}
  </section>
);

/** Running words at a readable width. */
export const Prose = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.prose)}>{children}</div>
);

export const Site = ({ children }: { children: ReactNode }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.site)}>
      <header {...stylex.props(styles.bar)}>
        <Link href="/" variant="plain" onClick={follow} aria-label={siteName}>
          <span {...stylex.props(styles.brand)}>
            <Icon icon={GraspLogo} />
            {siteWord}
          </span>
        </Link>
        <div {...stylex.props(styles.tools)}>
          <LanguagePicker />
          <LightDarkButton owner="interview" />
        </div>
      </header>
      <main {...stylex.props(styles.main)}>{children}</main>
      <footer {...stylex.props(styles.footer)}>
        <Separator />
        <nav aria-label={t`About the research`}>
          <div {...stylex.props(styles.links)}>
            <PageLink to="/">{t`All research`}</PageLink>
            <PageLink to="/about">{t`About`}</PageLink>
            <PageLink to="/methodology">{t`Methodology`}</PageLink>
            <PageLink to="/privacy">{t`Privacy`}</PageLink>
            <Link href="mailto:info@joingrasp.com" variant="plain">
              info@joingrasp.com
            </Link>
          </div>
        </nav>
        <Text size="xs" color="muted">
          {siteName}
        </Text>
      </footer>
    </div>
  );
};

/** A piece's kind, and how long it takes when it says. */
export const Meta = ({
  content,
  children,
}: {
  content: ResearchContent;
  children?: ReactNode;
}) => {
  const { i18n } = useLingui();
  return (
    <div {...stylex.props(styles.meta)}>
      <Badge variant="secondary">{i18n._(kindWords[content.kind].one)}</Badge>
      {content.minutes > 0 ? (
        <Text as="span" size="sm" color="muted">
          {plural(content.minutes, {
            one: "About # minute",
            other: "About # minutes",
          })}
        </Text>
      ) : null}
      {children}
    </div>
  );
};

/** The way back to everything, at the top of a piece's page. */
export const Back = () => {
  const { t } = useLingui();
  return (
    <PageLink to="/">
      <Icon icon={ArrowLeftIcon} />
      {t`All research`}
    </PageLink>
  );
};

/** A piece's own words: plain text in paragraphs, never markup. */
export const Body = ({ body }: { body: string }) => {
  const paragraphs = paragraphsOf(body);
  return paragraphs.length === 0 ? null : (
    <Prose>
      {paragraphs.map((paragraph) => (
        <Text key={paragraph}>{paragraph}</Text>
      ))}
    </Prose>
  );
};
