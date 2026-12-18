import { Button } from "@grasp-os/ui/components/button";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  HoverCard,
  HoverCardContent,
  HoverCardDescription,
  HoverCardTitle,
  HoverCardTrigger,
} from "@grasp-os/ui/components/hover-card";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Markdown } from "@grasp-os/ui/components/markdown";
import type { MarkdownLink } from "@grasp-os/ui/components/markdown";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@grasp-os/ui/components/sheet";
import { toast } from "@grasp-os/ui/components/toast";
import {
  CopyIcon,
  FolderIcon,
  HistoryIcon,
  Icon,
  RepeatIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing, tapTargetAfter } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { MountainIcon } from "@hugeicons/core-free-icons";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { orbIcon } from "../agents/orb/orb-icon.ts";
import { noteLink } from "../brain/note-page.tsx";
import { copyText } from "../copy.ts";
import { formatDate, formatDateTime } from "../format.ts";
import type { LibraryDocument, LibraryScope, Version } from "./contract.ts";
import {
  CITED,
  copyOf,
  readingOf,
  SAID,
  versionText,
} from "./document-text.ts";
import type { Citation } from "./document-text.ts";
import { kinds } from "./library-lines.tsx";
import { docOf, searchIn } from "./place.ts";

// One document of the library, in one calm reading column whatever it is: a
// page someone wrote, one composed for this reader, a source or a skill. Its
// title, one line of where its words come from, and the words themselves. A
// number after a sentence leads to the source it quotes; what is not settled
// is said once, under the page, and settled in Home. All there is to do with
// a page stands behind the … in the bar (`DocumentMenu`).

const styles = stylex.create({
  pane: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: 0,
    overflowX: "clip",
    overflowY: "auto",
    scrollbarWidth: "thin",
    scrollbarColor: `${colors.border} transparent`,
  },
  column: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "44rem",
    marginInline: "auto",
    paddingBlockStart: { default: space["12"], [media.maxSm]: space["5"] },
    paddingBlockEnd: space["24"],
    fontFamily: font.sans,
  },
  line: {
    overflowX: "clip",
    margin: 0,
    marginBlockStart: space["3"],
    marginBlockEnd: { default: space["10"], [media.maxSm]: space["7"] },
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  // Each part's dot stands before it, in room that the line cuts off where
  // it starts: the first part of a line shows none, however they wrap.
  parts: {
    display: "flex",
    flexWrap: "wrap",
    marginInlineStart: `calc(-1 * ${space["5"]})`,
  },
  part: {
    position: "relative",
    paddingInlineStart: space["5"],
    whiteSpace: "nowrap",
    "::before": {
      content: '"·"',
      position: "absolute",
      insetInlineStart: 0,
      width: space["5"],
      textAlign: "center",
    },
  },
  said: {
    marginInlineStart: space["1"],
    fontSize: font.textXs,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
  // A number in a line of words, no taller than the line.
  cite: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    minWidth: size.badgeHeightSm,
    height: size.badgeHeightSm,
    marginBlock: `calc((1lh - ${size.badgeHeightSm}) / 2)`,
    marginInlineStart: `calc(${space["1"]} / 2)`,
    paddingInline: space["1"],
    borderRadius: radius.full,
    backgroundColor: {
      default: colors.muted,
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
    },
    fontSize: font.textXs,
    fontVariantNumeric: "tabular-nums",
    lineHeight: 1,
    textDecoration: "none",
    verticalAlign: "top",
    transitionProperty: "color, background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  open: {
    marginBlockStart: space["10"],
    paddingInlineStart: space["4"],
    borderInlineStartWidth: size.codeBlockBarWidth,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  openLine: { margin: 0 },
  used: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    marginBlockStart: space["12"],
    paddingBlockStart: space["4"],
    borderBlockStartWidth: 1,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  usedName: { marginInlineEnd: space["1"] },
  version: {
    paddingBlock: space["4"],
    borderBlockEndWidth: { default: 1, ":last-child": 0 },
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
  },
  versionHead: {
    display: "flex",
    justifyContent: "space-between",
    gap: space["3"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  versions: { margin: 0, padding: 0, listStyle: "none" },
});

/** A sentence's source: its number, what it says resting on it, and the source itself on a press. */
const CitationLink = ({
  number,
  citation,
  scope,
}: {
  number: string;
  citation: Citation;
  scope: LibraryScope;
}) => {
  const { t } = useLingui();
  const { title, quote, ref } = citation;
  return (
    <HoverCard openDelay={200}>
      <HoverCardTrigger asChild variant="default">
        <Link
          aria-label={t`Source ${number}: ${title}`}
          search={searchIn(scope, { doc: docOf(ref) })}
          to="/brain-look"
          {...stylex.props(styles.cite, tapTargetAfter, focusRing)}
        >
          {number}
        </Link>
      </HoverCardTrigger>
      <HoverCardContent>
        <HoverCardTitle>{title}</HoverCardTitle>
        <HoverCardDescription>{quote}</HoverCardDescription>
      </HoverCardContent>
    </HoverCard>
  );
};

/** What a link of a living page's text is drawn as: a source's number, who said it, or a link. */
const drawLink = (
  link: MarkdownLink,
  cited: readonly Citation[],
  scope: LibraryScope
): ReactNode => {
  if (link.href === SAID) {
    return <span {...stylex.props(styles.said)}>{link.children}</span>;
  }
  const number = link.href.startsWith(CITED)
    ? link.href.slice(CITED.length)
    : "";
  const citation = cited[Number(number) - 1];
  return citation === undefined ? (
    noteLink(link)
  ) : (
    <CitationLink citation={citation} number={number} scope={scope} />
  );
};

export const DocumentReader = ({
  document,
  scope,
}: {
  document: LibraryDocument;
  scope: LibraryScope;
}) => {
  const { t, i18n } = useLingui();
  const title = useId();
  const { text, disputed, cited } = readingOf(document);
  const links = (link: MarkdownLink): ReactNode =>
    document.kind === "living" ? drawLink(link, cited, scope) : noteLink(link);
  const review =
    document.kind === "living" ? document.disagreements[0]?.review : undefined;
  const usedBy = document.kind === "playbook" ? document.usedBy : [];
  const date = formatDate(document.updatedAt);
  return (
    <div {...stylex.props(styles.pane)}>
      <article aria-labelledby={title} {...stylex.props(styles.column)}>
        <Heading id={title} level={1} size="xl">
          {document.title}
        </Heading>
        <p {...stylex.props(styles.line)}>
          <span {...stylex.props(styles.parts)}>
            <span {...stylex.props(styles.part)}>
              {i18n._(kinds[document.ref.kind].words)}
            </span>
            {document.kind === "living" ? (
              <span {...stylex.props(styles.part)}>
                <Trans>composed for you</Trans>
              </span>
            ) : null}
            <time
              dateTime={document.updatedAt}
              title={formatDateTime(document.updatedAt)}
              {...stylex.props(styles.part)}
            >
              {t`Updated ${date}`}
            </time>
          </span>
        </p>
        <Markdown headingLevel={2} renderLink={links}>
          {text}
        </Markdown>
        {review === undefined ? null : (
          <aside aria-label={t`Not settled yet`} {...stylex.props(styles.open)}>
            <p {...stylex.props(styles.openLine)}>
              <Trans>
                Two accounts differ here.{" "}
                <TextLink asChild>
                  <Link to={review.href}>Review in Home</Link>
                </TextLink>
              </Trans>
            </p>
            <Markdown renderLink={links} size="sm">
              {disputed}
            </Markdown>
          </aside>
        )}
        {usedBy.length === 0 ? null : (
          <footer {...stylex.props(styles.used)}>
            <span {...stylex.props(styles.usedName)}>
              {t({
                message: "Used by",
                context: "the agents and workflows that use a page",
              })}
            </span>
            {usedBy.map((each) => (
              <Button asChild key={each.href} size="sm" variant="outline">
                <Link to={each.href}>
                  <Icon
                    icon={each.kind === "teammate" ? orbIcon : RepeatIcon}
                  />
                  {each.title}
                </Link>
              </Button>
            ))}
          </footer>
        )}
      </article>
    </div>
  );
};

/** A document's versions, newest first, in a sheet beside it. */
const VersionHistory = ({
  document,
  versions,
  open,
  onOpenChange,
}: {
  document: LibraryDocument;
  versions: readonly Version[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => (
  <Sheet onOpenChange={onOpenChange} open={open}>
    <SheetContent>
      <SheetHeader>
        <SheetTitle>
          <Trans>Version history</Trans>
        </SheetTitle>
      </SheetHeader>
      <SheetBody>
        <ol {...stylex.props(styles.versions)}>
          {versions.map(({ version, updatedAt, text }, index) => (
            <li key={version} {...stylex.props(styles.version)}>
              <span {...stylex.props(styles.versionHead)}>
                <time dateTime={updatedAt}>{formatDateTime(updatedAt)}</time>
                {index === 0 ? (
                  <span>
                    <Trans context="the version of a page that counts now">
                      Current
                    </Trans>
                  </span>
                ) : null}
              </span>
              <Markdown headingLevel={3} renderLink={noteLink} size="sm">
                {versionText(document, text)}
              </Markdown>
            </li>
          ))}
        </ol>
      </SheetBody>
    </SheetContent>
  </Sheet>
);

/** What there is to do with the open document, behind the … in the bar. */
export const DocumentMenu = ({
  document,
  folder,
  scope,
}: {
  document: LibraryDocument;
  /** The id of the folder that holds it. */
  folder: string;
  scope: LibraryScope;
}) => {
  const { t } = useLingui();
  const [history, setHistory] = useState(false);
  const versions = "versions" in document ? document.versions : [];
  const items: DropdownMenuMoreItem[] = [
    {
      label: t`Copy Markdown`,
      icon: CopyIcon,
      onSelect: () => {
        void (async () => {
          if (await copyText(copyOf(document, t`Not settled yet`))) {
            toast.success(t`Markdown copied`);
          } else {
            toast.error(t`Copying didn't work`);
          }
        })();
      },
    },
    ...(versions.length > 1
      ? [
          {
            label: t`Version history`,
            icon: HistoryIcon,
            onSelect: () => {
              setHistory(true);
            },
          },
        ]
      : []),
    {
      label: t`Back to folder`,
      icon: FolderIcon,
      render: <Link search={searchIn(scope, { folder })} to="/brain-look" />,
    },
    ...(scope === "company"
      ? [
          {
            label: t`Show on Island`,
            icon: MountainIcon,
            render: (
              <Link search={{ folder, view: "island" }} to="/brain-look" />
            ),
          },
        ]
      : []),
  ];
  return (
    <>
      <DropdownMenuMore aria-label={t`More for this page`} items={items} />
      <VersionHistory
        document={document}
        onOpenChange={setHistory}
        open={history}
        versions={versions}
      />
    </>
  );
};
