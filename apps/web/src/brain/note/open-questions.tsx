import type { Gap, Workspace } from "@grasp-os/shared/brain";
import { isAdmin } from "@grasp-os/shared/roles";
import { Button } from "@grasp-os/ui/components/button";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { colors, font, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouteContext, useRouter } from "@tanstack/react-router";

import { useCore } from "../../use-core.ts";
import type { Note } from "../brain.ts";
import { NoteSection } from "./note-layout.tsx";

// The questions about a note the brain still waits on, first in its text
// column: they are sentences and need its width. Each says whether its
// owner was asked and who can answer it, opens on its own page, and, for
// the company's admins, asks its owner where nobody has yet (core decides
// who may, as on Activity).

const styles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  question: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["4"],
    rowGap: space["2"],
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderRadius: radius.base,
    backgroundColor: colors.warningSubtle,
  },
  words: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    flexGrow: 1,
    flexBasis: `calc(4 * ${space["16"]})`,
    minWidth: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  asked: { fontWeight: font.weightMedium, color: colors.foreground },
  meta: { color: colors.mutedForeground },
});

/** A question still open about a note: no answer yet, and not closed. */
const stillOpen = (gap: Gap): boolean =>
  gap.closedAt === undefined && gap.answer === undefined;

/** The questions still open about any of `ids`, in the brain's order. */
export const openQuestionsAbout = (
  workspace: Workspace,
  ids: readonly string[]
): Gap[] =>
  workspace.gaps.filter(
    (gap) => stillOpen(gap) && gap.about.some((id) => ids.includes(id))
  );

/** One open question: its words, whether its owner was asked and who can answer, and Ask for an admin. */
const Question = ({
  gap,
  about,
  onAsk,
}: {
  gap: Gap;
  /** The note it is about, where that is not the page's own. */
  about: Note | undefined;
  onAsk: ((gap: Gap) => Promise<void>) | undefined;
}) => {
  const { t } = useLingui();
  const role = gap.owner;
  const { question } = gap;
  const step =
    gap.askedAt === undefined
      ? t`Not asked yet · the ${role} can answer it`
      : t`Asked · waiting on the ${role}`;
  const work = about?.title ?? "";
  return (
    <li {...stylex.props(styles.question)}>
      <span {...stylex.props(styles.words)}>
        <span {...stylex.props(styles.asked)}>
          <TextLink asChild variant="plain">
            <Link params={{ noteId: gap.id }} to="/brain/$noteId">
              {gap.question}
            </Link>
          </TextLink>
        </span>
        <span {...stylex.props(styles.meta)}>
          {about === undefined ? step : t`About ${work} · ${step}`}
        </span>
      </span>
      {onAsk === undefined || gap.askedAt !== undefined ? null : (
        <Button
          aria-label={t`Ask the ${role}: ${question}`}
          errorText={t`Not asked`}
          loadingText={t`Asking`}
          onClick={async () => {
            await onAsk(gap);
          }}
          size="sm"
          successText={t`Asked`}
          variant="outline"
        >
          {t({ message: "Ask", context: "ask the person who can answer" })}
        </Button>
      )}
    </li>
  );
};

/**
 * "Still open": the questions about `note`, and about the other notes
 * `alsoAbout` names (a team's pieces of work), each saying which; none
 * when nothing is open.
 */
export const OpenQuestions = ({
  note,
  workspace,
  byId,
  alsoAbout,
  title,
  id: sectionId,
}: {
  note: Note;
  workspace: Workspace;
  byId: ReadonlyMap<string, Note>;
  alsoAbout?: readonly string[];
  /** Where a link on the page leads to the section. */
  id?: string;
  /** The section's heading. @default "Still open" */
  title?: string;
}) => {
  const { t } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  const core = useCore();
  const router = useRouter();
  const others = alsoAbout ?? [];
  const gaps = openQuestionsAbout(workspace, [note.id, ...others]);
  if (gaps.length === 0) {
    return null;
  }
  const ask = isAdmin(identity.role)
    ? async (gap: Gap) => {
        await core.withSession(async (session) => {
          await session.brain.askAboutGap(gap.id);
        });
        await router.invalidate({ sync: true });
      }
    : undefined;
  return (
    <NoteSection
      count={gaps.length}
      id={sectionId}
      title={
        title ??
        t({
          message: "Still open",
          context: "questions about a note not answered yet",
        })
      }
    >
      <ul {...stylex.props(styles.list)}>
        {gaps.map((gap) => (
          <Question
            about={
              gap.about.includes(note.id)
                ? undefined
                : others
                    .filter((id) => gap.about.includes(id))
                    .map((id) => byId.get(id))
                    .find((each) => each !== undefined)
            }
            gap={gap}
            key={gap.id}
            onAsk={ask}
          />
        ))}
      </ul>
    </NoteSection>
  );
};
