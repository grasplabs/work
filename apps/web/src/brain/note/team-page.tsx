import type { Workspace } from "@grasp-os/shared/brain";
import { isAdmin } from "@grasp-os/shared/roles";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { UsersIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouteContext } from "@tanstack/react-router";
import { Fragment } from "react";

import { formatDay, formatList, formatNumber } from "../../format.ts";
import { teamOfWork } from "../brain-atlas.ts";
import { brainLinks } from "../brain-links.ts";
import type { BrainLink } from "../brain-links.ts";
import { given, interviewsFor, statementWords } from "../brain.ts";
import type { Note } from "../brain.ts";
import { latest } from "../history.ts";
import { Mark } from "../region-marks.tsx";
import { Facts, NoteLinks, Sources } from "./facts.tsx";
import type { NoteFact } from "./facts.tsx";
import { History } from "./history.tsx";
import { MentionedBy } from "./mentioned-by.tsx";
import { NoteLayout, NoteSection } from "./note-layout.tsx";
import { kindWord, noteRefs, regionParent } from "./note-props.ts";
import type { NotePageProps } from "./note-props.ts";
import { openQuestionsAbout, OpenQuestions } from "./open-questions.tsx";
import { StateMark } from "./state-mark.tsx";
import { TrustLine } from "./trust-line.tsx";

// A team's page (GRA-2531): what it holds as one line of links down the
// page, then its open questions, its pieces of work with their state from
// core, where its work passes to another team and who told it, the same
// pain in other teams, and the tools it works in. A team's page is its
// work, never its people's words: what they said stands on the pages of
// the work. Nothing counts the people who talked.

const styles = stylex.create({
  holds: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: space["2"],
    rowGap: space["1"],
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  rows: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["4"],
    rowGap: space["1"],
    paddingBlock: space["3"],
    borderTopWidth: { default: size.hairline, ":first-child": 0 },
    borderTopStyle: "solid",
    borderTopColor: colors.border,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  grow: { flexGrow: 1, flexBasis: `calc(3 * ${space["16"]})`, minWidth: 0 },
  muted: { color: colors.mutedForeground },
  open: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    color: colors.mutedForeground,
  },
  handover: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    flexGrow: 1,
    flexBasis: `calc(4 * ${space["16"]})`,
    minWidth: 0,
  },
  quote: { color: colors.mutedForeground, overflowWrap: "break-word" },
  group: { display: "flex", flexDirection: "column", gap: space["1"] },
  groupTitle: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
  },
});

/** The teams a link's statements were told by: the team of each conversation they were said in. */
const toldByOf = (ws: Workspace, link: BrainLink): string[] => {
  const told = link.statements.flatMap((id) => {
    const sourceId = ws.statements.find((each) => each.id === id)?.sourceId;
    const source = ws.sources.find((each) => each.id === sourceId);
    const team =
      source?.kind === "interview" || source?.kind === "chat"
        ? source.teamIds?.[0]
        : undefined;
    return team === undefined ? [] : [team];
  });
  return [...new Set(told)];
};

/** A link to another note, by id, with its title. */
const NoteLink = ({ note }: { note: Note }) => (
  <TextLink asChild>
    <Link params={{ noteId: note.id }} to="/brain/$noteId">
      {note.title}
    </Link>
  </TextLink>
);

/** Who told a handover: both teams, the teams core names, or one side. */
const toldText = (bothSides: boolean, tellers: string, i18n: I18n): string => {
  if (bothSides) {
    return i18n._(msg`Told by both teams`);
  }
  return tellers === ""
    ? i18n._(msg`Told by one side`)
    : i18n._(msg`Told by ${tellers}`);
};

/** Where the team's work passes to another team, grouped by that team: the work, what was said and who told it. */
const Handovers = ({
  team,
  links,
  workspace,
  byId,
}: {
  team: Note;
  links: readonly BrainLink[];
  workspace: Workspace;
  byId: ReadonlyMap<string, Note>;
}) => {
  const { t, i18n } = useLingui();
  const names = (ids: readonly string[]) =>
    formatList(noteRefs(ids, byId, workspace).map(({ label }) => label));
  // Each other team the work passes to, as the brain names it.
  const others = [
    ...new Set(
      links.flatMap((link) => link.teams.filter((id) => id !== team.id))
    ),
  ].flatMap((id) =>
    noteRefs([id], byId, workspace).map((ref) => ({ id, label: ref.label }))
  );
  if (links.length === 0) {
    return null;
  }
  return (
    <NoteSection
      count={links.length}
      id="team-handovers"
      title={t`Where the work passes on`}
    >
      {others.map(({ id: other, label: name }) => {
        const otherNote = byId.get(other);
        return (
          <div key={other} {...stylex.props(styles.group)}>
            <h3 {...stylex.props(styles.groupTitle)}>
              {otherNote === undefined ? (
                t`With ${name}`
              ) : (
                <Trans context="a handover: with this team">
                  With <NoteLink note={otherNote} />
                </Trans>
              )}
            </h3>
            <ul {...stylex.props(styles.rows)}>
              {links
                .filter((link) => link.teams.includes(other))
                .map((link) => {
                  const work = byId.get(link.work);
                  const first = workspace.statements.find(
                    (each) => each.id === link.statements[0]
                  );
                  const tellers = names(toldByOf(workspace, link));
                  return (
                    <li key={link.id} {...stylex.props(styles.row)}>
                      <span {...stylex.props(styles.handover)}>
                        <span>
                          {work === undefined ? null : <NoteLink note={work} />}
                        </span>
                        {first === undefined ? null : (
                          <span {...stylex.props(styles.quote)}>
                            {statementWords(first.id, first.text)}
                          </span>
                        )}
                      </span>
                      <span {...stylex.props(styles.muted)}>
                        {toldText(link.bothSides, tellers, i18n)}
                      </span>
                    </li>
                  );
                })}
            </ul>
          </div>
        );
      })}
    </NoteSection>
  );
};

/** What the team's lead's interview stands at: whether it happened, or who is still to be. */
const interviewText = (
  workspace: Workspace,
  teamId: string,
  i18n: I18n
): string => {
  const team = workspace.teams.find((each) => each.id === teamId);
  // Its lead's interview first: a lead interviewed and since taken off the staff list still counts.
  if (team !== undefined && interviewsFor(workspace, team).length > 0) {
    return i18n._(
      msg({ message: "Yes", context: "a team's lead was interviewed" })
    );
  }
  const stakeholder =
    team === undefined ? undefined : latest(team.stakeholders);
  if (stakeholder === undefined) {
    return i18n._(msg`No lead named yet`);
  }
  const { role } = stakeholder;
  if (given(stakeholder.invitedAt)) {
    const day = formatDay(stakeholder.invitedAt);
    return i18n._(msg`Not yet. The ${role} was invited on ${day}.`);
  }
  return i18n._(msg`Not yet. The ${role} is not invited yet.`);
};

/** "Its work": the team's pieces of work, each with how far it is known and what is still open; none when it has none. */
const TeamWork = ({
  work,
  workspace,
}: {
  work: readonly Note[];
  workspace: Workspace;
}) => {
  const { t } = useLingui();
  if (work.length === 0) {
    return null;
  }
  return (
    <NoteSection count={work.length} id="team-work" title={t`Its work`}>
      <ul {...stylex.props(styles.rows)}>
        {work.map((each) => {
          const open = openQuestionsAbout(workspace, [each.id]).length;
          return (
            <li key={each.id} {...stylex.props(styles.row)}>
              <span {...stylex.props(styles.grow)}>
                <NoteLink note={each} />
              </span>
              <StateMark state={workspace.known.work[each.id] ?? "waiting"} />
              {open > 0 ? (
                <span {...stylex.props(styles.open)}>
                  <Mark state="open" />
                  {t({
                    message: plural(open, {
                      one: "# still open",
                      other: "# still open",
                    }),
                    comment: "How many questions about a note are still open",
                  })}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </NoteSection>
  );
};

/**
 * The team's facts: its size, roles, its lead's interview, whether it is
 * invited, and who is named. Its lead, its lead's interview and which teams
 * are invited are the onboarding's, which core gives an admin alone
 * (brain-rpc.ts): for anyone else they are left out, never said as "No".
 */
const teamFacts = (
  workspace: Workspace,
  teamId: string,
  admin: boolean,
  i18n: I18n
): NoteFact[] => {
  const team = workspace.teams.find(({ id }) => id === teamId);
  const count = team === undefined ? undefined : latest(team.counts);
  const people = count?.people ?? undefined;
  const roles = count?.roles ?? [];
  return [
    {
      name: i18n._(
        msg({ message: "Size", context: "fact: how many people a team has" })
      ),
      value:
        people === undefined || people === null
          ? i18n._(msg`Not known`)
          : i18n._(
              msg`${plural(people, { one: "# person", other: "# people" })}`
            ),
    },
    ...(roles.length > 0
      ? [
          {
            name: i18n._(
              msg({ message: "Roles", context: "fact: the roles in a team" })
            ),
            value: formatList(
              roles.map((role) =>
                role.people === null
                  ? role.name
                  : `${role.name} (${formatNumber(role.people)})`
              )
            ),
          },
        ]
      : []),
    ...(admin
      ? [
          {
            name: i18n._(
              msg({
                message: "Lead interviewed",
                context: "fact: whether a team's lead was interviewed",
              })
            ),
            value: interviewText(workspace, teamId, i18n),
          },
          {
            name: i18n._(msg`Invited for interviews`),
            value: i18n._(
              workspace.vision.inviteTeamIds.includes(teamId)
                ? msg({
                    message: "Yes",
                    context: "a team is invited for interviews",
                  })
                : msg({
                    message: "No",
                    context: "a team is not invited for interviews",
                  })
            ),
          },
        ]
      : []),
    {
      name: i18n._(msg`Who is named`),
      value: i18n._(
        msg`Beside a statement, a team is named once five conversations have told its piece of work, and a role only where five or more people in the team hold it.`
      ),
    },
  ];
};

/** A team's page: what it does, how far it is known, its work, where its work passes on, and its facts. */
export const TeamPage = ({ note, workspace, brain, byId }: NotePageProps) => {
  const { t, i18n } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  const team = workspace.teams.find(({ id }) => id === note.id);
  const state = workspace.known.teams[note.id] ?? "waiting";
  const work = brain.notes.filter(
    (each) =>
      each.kind === "candidate" && teamOfWork(workspace, each) === note.id
  );
  const links = brainLinks(workspace).filter((link) =>
    link.teams.includes(note.id)
  );
  const handovers = links.filter((link) => link.kind === "handover");
  const pains = links.filter((link) => link.kind === "samePain");
  const tools = brain.notes.filter(
    (each) =>
      each.kind === "tool" &&
      workspace.tools
        .find(({ id }) => id === each.id)
        ?.teamIds.includes(note.id) === true
  );
  const questions = openQuestionsAbout(workspace, [
    note.id,
    ...work.map(({ id }) => id),
  ]);
  const people = team === undefined ? undefined : latest(team.counts)?.people;
  // Named for the words that count them.
  const pieces = work.length;
  const passed = handovers.length;
  const used = tools.length;
  const asked = questions.length;
  const holds = [
    people === undefined || people === null
      ? undefined
      : {
          href: "#note-facts",
          label: t`${plural(people, { one: "# person", other: "# people" })}`,
        },
    work.length > 0
      ? {
          href: "#team-work",
          label: t`${plural(pieces, { one: "# piece of work", other: "# pieces of work" })}`,
        }
      : undefined,
    handovers.length > 0
      ? {
          href: "#team-handovers",
          label: t`${plural(passed, { one: "# handover", other: "# handovers" })}`,
        }
      : undefined,
    tools.length > 0
      ? {
          href: "#team-tools",
          label: t`${plural(used, { one: "# tool", other: "# tools" })}`,
        }
      : undefined,
    questions.length > 0
      ? {
          href: "#team-questions",
          label: t`${plural(asked, { one: "# question", other: "# questions" })}`,
        }
      : undefined,
  ].filter((each) => each !== undefined);
  const facts = teamFacts(workspace, note.id, isAdmin(identity.role), i18n);
  return (
    <NoteLayout
      facts={
        <>
          <Facts facts={facts} />
          <Sources note={note} />
        </>
      }
      icon={UsersIcon}
      kind={i18n._(kindWord("team"))}
      lead={team?.does}
      parent={regionParent(workspace, brain, note.id)}
      title={note.title}
      trust={
        <TrustLine open={questions.length} state={state}>
          {state === "heard"
            ? t`A piece of its work is known, or its people's account of how the team works stands.`
            : t`Known once a piece of its work is known, or once its people have told how the team works.`}
        </TrustLine>
      }
    >
      {holds.length > 0 ? (
        <p {...stylex.props(styles.holds)}>
          {holds.map((each, index) => (
            <Fragment key={each.href}>
              {index > 0 ? <span aria-hidden="true">·</span> : null}
              <TextLink href={each.href}>{each.label}</TextLink>
            </Fragment>
          ))}
        </p>
      ) : null}
      <OpenQuestions
        alsoAbout={work.map(({ id }) => id)}
        byId={byId}
        id="team-questions"
        note={note}
        workspace={workspace}
      />
      <TeamWork work={work} workspace={workspace} />
      <Handovers
        byId={byId}
        links={handovers}
        team={note}
        workspace={workspace}
      />
      {pains.length > 0 ? (
        <NoteSection
          count={pains.length}
          title={t`The same pain in other teams`}
        >
          <ul {...stylex.props(styles.rows)}>
            {pains.map((link) => {
              const workNote = byId.get(link.work);
              const teams = formatList(
                noteRefs(
                  link.teams.filter((id) => id !== note.id),
                  byId,
                  workspace
                ).map(({ label }) => label)
              );
              return (
                <li key={link.id} {...stylex.props(styles.row)}>
                  <span {...stylex.props(styles.grow)}>
                    {workNote === undefined ? null : (
                      <NoteLink note={workNote} />
                    )}
                  </span>
                  <span
                    {...stylex.props(styles.muted)}
                  >{t`Also told by ${teams}`}</span>
                </li>
              );
            })}
          </ul>
        </NoteSection>
      ) : null}
      {tools.length > 0 ? (
        <NoteSection count={tools.length} id="team-tools" title={t`Works in`}>
          <NoteLinks
            refs={tools.map((each) => ({ label: each.title, to: each.id }))}
          />
        </NoteSection>
      ) : null}
      <MentionedBy byId={byId} note={note} workspace={workspace} />
      <History note={note} />
    </NoteLayout>
  );
};
