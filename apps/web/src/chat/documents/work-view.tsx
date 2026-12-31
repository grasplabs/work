import type { ChatSheet } from "@grasp-os/shared/chat-task";
import { isChatSheet } from "@grasp-os/shared/chat-task";
import { calculateSheet } from "@grasp-os/shared/sheets";
import { isTitleSlide, slidesOf } from "@grasp-os/shared/slides";
import type { Slide } from "@grasp-os/shared/slides";
import { Markdown } from "@grasp-os/ui/components/markdown";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { AnswerLinks } from "../thread/answer-words.tsx";
import { citedAnswer } from "../thread/web-citations.ts";
import type { FoundPages } from "../thread/web-citations.ts";
import { Citations } from "../thread/web-sources.tsx";
import { cellText } from "./sheet-text.ts";
import { isSlides, openingOf } from "./work-files.ts";
import type { Version } from "./written.ts";

// What an agent wrote, to read whole: a document by the rules an answer's
// words are drawn by (its links ask first), slides one under another as
// they are shown, a spreadsheet as its tabs with what its formulas come to.

const styles = stylex.create({
  slides: {
    display: "grid",
    gap: space["4"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  // As a slide stands, and taller where it holds more than fits so. Its
  // words stand as large on it as they do shown.
  slide: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    aspectRatio: "16 / 9",
    padding: space["6"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: colors.card,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  large: { zoom: { default: 1.5, [media.maxSm]: 1 } },
  // On its own dark ground, whatever the page's.
  opening: {
    justifyContent: "center",
    borderColor: "transparent",
    backgroundColor: colors.brandPine,
    colorScheme: "dark",
  },
  openingTitle: {
    fontFamily: font.serif,
    fontSize: font.headingMd,
    lineHeight: font.headingMdLine,
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingTitle,
  },
  document: { display: "grid", gap: space["5"], minWidth: 0 },
  documentTitle: {
    margin: 0,
    fontFamily: font.serif,
    fontSize: font.headingMd,
    lineHeight: font.headingMdLine,
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingTitle,
    overflowWrap: "anywhere",
  },
  title: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textLg,
    lineHeight: font.textLgLine,
    fontWeight: font.weightSemibold,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  notes: { paddingBlockStart: space["2"], whiteSpace: "pre-line" },
  sheet: { display: "grid", gap: space["3"], minWidth: 0 },
});

/** The words of `children`, with the pages they cite. */
const Words = ({
  children,
  found,
}: {
  children: string;
  found: FoundPages;
}) => {
  const { text, citations } = citedAnswer(children, found, false);
  return (
    <Citations value={citations}>
      <AnswerLinks>
        <Markdown headingLevel={3} live="off">
          {text}
        </Markdown>
      </AnswerLinks>
    </Citations>
  );
};

/** One slide, the `at`th of all, as it is shown. */
export const SlideView = ({
  slide,
  at,
  found,
  large = false,
}: {
  slide: Omit<Slide, "notes">;
  at: number;
  found: FoundPages;
  /** To be read from across the window. */
  large?: boolean;
}) => {
  const { title, body } = slide;
  const opening = isTitleSlide(slide, at);
  return (
    <div
      {...stylex.props(
        styles.slide,
        opening && styles.opening,
        large && styles.large
      )}
    >
      {title === "" ? null : (
        <h3 {...stylex.props(styles.title, opening && styles.openingTitle)}>
          {title}
        </h3>
      )}
      {body === "" ? null : <Words found={found}>{body}</Words>}
    </div>
  );
};

/** A document as its first page has it: its title over its words, where the file puts it there. */
export const PageView = ({
  title,
  markdown,
  found,
}: {
  title: string;
  markdown: string;
  found: FoundPages;
}) => {
  const { body, heading } = openingOf(title, markdown);
  return (
    <div {...stylex.props(styles.document)}>
      {heading ? (
        <h2 {...stylex.props(styles.documentTitle)}>{title}</h2>
      ) : null}
      <Words found={found}>{body}</Words>
    </div>
  );
};

const Slides = ({
  markdown,
  found,
}: {
  markdown: string;
  found: FoundPages;
}) => (
  <ol
    // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
    role="list"
    {...stylex.props(styles.slides)}
  >
    {slidesOf(markdown).map(({ notes, ...slide }, at) => (
      <li key={at}>
        <SlideView at={at} found={found} large slide={slide} />
        {notes === "" ? null : (
          <div {...stylex.props(styles.notes)}>
            <Text as="p" color="muted" size="sm">
              <Trans>Notes: {notes}</Trans>
            </Text>
          </div>
        )}
      </li>
    ))}
  </ol>
);

/** The most rows of a tab drawn: past them the file is the place to read it. */
const rowsShown = 200;

const Sheet = ({
  sheet: { tabs },
  tab: shown,
  onTab,
}: {
  sheet: ChatSheet;
  tab: number;
  onTab: (tab: number) => void;
}) => {
  const { t, i18n } = useLingui();
  const { values } = calculateSheet(tabs);
  const tables = tabs.map(({ name, columns, rows, total = false }, tab) => (
    <TabsContent key={name} value={String(tab)}>
      <div {...stylex.props(styles.sheet)}>
        <Table aria-label={name} density="compact">
          <TableHeader>
            <TableRow>
              {columns.map(({ name: column, type = "text" }, at) => (
                <TableHead align={type === "text" ? "start" : "end"} key={at}>
                  {column}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {(values[tab] ?? []).slice(0, rowsShown).map((row, rowAt) => (
              <TableRow key={rowAt}>
                {columns.map((column, at) => {
                  const text = cellText(row[at] ?? null, column, i18n.locale);
                  return (
                    <TableCell
                      align={
                        (column.type ?? "text") === "text" ? "start" : "end"
                      }
                      key={at}
                      rowHeader={at === 0}
                      wrap={text.length > 30}
                    >
                      {total && rowAt === rows.length - 1 ? (
                        <strong>{text}</strong>
                      ) : (
                        text
                      )}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {rows.length > rowsShown ? (
          <Text as="p" color="muted" size="sm">
            <Plural
              one="The first # row. The file has them all."
              other="The first # rows. The file has them all."
              value={rowsShown}
            />
          </Text>
        ) : null}
      </div>
    </TabsContent>
  ));
  return (
    <Tabs
      onValueChange={(value) => {
        onTab(Number(value ?? 0));
      }}
      value={String(shown)}
    >
      {tabs.length > 1 ? (
        <TabsList aria-label={t`Tabs`} variant="line">
          {tabs.map(({ name }, tab) => (
            <TabsTrigger key={name} value={String(tab)}>
              {name}
            </TabsTrigger>
          ))}
        </TabsList>
      ) : null}
      {tables}
    </Tabs>
  );
};

export const WorkView = ({
  version: { document, found },
  tab,
  onTab,
}: {
  version: Version;
  /** The tab of a spreadsheet that shows. */
  tab: number;
  onTab: (tab: number) => void;
}) => {
  if (isChatSheet(document)) {
    return <Sheet onTab={onTab} sheet={document} tab={tab} />;
  }
  const { title, markdown, language } = document;
  return (
    <div lang={language}>
      {isSlides(document) ? (
        <Slides found={found} markdown={markdown} />
      ) : (
        <PageView found={found} markdown={markdown} title={title} />
      )}
    </div>
  );
};
