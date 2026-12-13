import type {
  Opportunity,
  OpportunityBasis,
  OpportunityForm,
  SeenRoutine,
  SeenStep,
} from "@grasp-os/shared/opportunities";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import { Empty, EmptyHeader, EmptyTitle } from "@grasp-os/ui/components/empty";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";

import { StarterTip } from "../chat/starter-tip.tsx";
import { useNewChat } from "../chat/use-new-chat.ts";
import type { CoreConnection } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import { ErrorText } from "../error-text.tsx";
import { formatDecimal, formatList } from "../format.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { OpportunitiesFrame } from "./opportunities-frame.tsx";
import { briefOf, titleOf } from "./opportunity-drafts.ts";

// Opportunities (GRA-1750): what Grasp could automate or improve, from how
// the company's teams describe their work and how five or more of a team
// were seen doing it (GRA-1764), for admins. Each is one of a team's
// routines, the largest first, with what it rests on and what Grasp
// proposes; an admin dismisses one until its evidence changes, or drafts
// it (GRA-1751): an App on New app, a workflow in a chat, a skill on
// Skills, each started with what the card shows, under the admin's own
// name (opportunity-drafts.ts). Core holds every rule (opportunities.ts):
// the page only asks.

/** Hides `opportunity` for every admin, or shows it again; why not, when it wasn't. */
const acting = async (
  core: CoreConnection,
  { routine, evidence }: Opportunity,
  hide: boolean
): Promise<string | undefined> => {
  try {
    await core.withSession(async (session) => {
      await (hide
        ? session.opportunities.dismiss({ routine, evidence })
        : session.opportunities.restore({ routine, evidence }));
    });
    return undefined;
  } catch (error) {
    return changeFailureText(error);
  }
};

/**
 * Has the route read the page again: done however it went, as the page
 * shows what the route read (a read that failed says so itself).
 * Outside the page, as the React Compiler can't compile `try`.
 */
const readAgain = async (reread: () => Promise<void>): Promise<void> => {
  try {
    await reread();
  } catch {
    // The page shows the route's last read, which says why.
  }
};

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: space["3"] },
  card: { display: "flex", flexDirection: "column", gap: space["4"] },
  head: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: space["3"],
  },
  words: { display: "flex", flexDirection: "column", gap: space["1"] },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  cards: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // A routine's steps, numbered.
  steps: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
    paddingInlineStart: space["5"],
    listStyleType: "decimal",
  },
  plain: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
});

/** What Grasp proposes, as the page names it; none proposed yet, when it couldn't ask a model. */
const FormTag = ({ form }: { form: OpportunityForm | null }) => {
  const { t } = useLingui();
  const labels: Record<OpportunityForm, string> = {
    workflow: t({
      message: "A workflow",
      context: "what an opportunity could become",
    }),
    app: t({
      message: "An App",
      context: "what an opportunity could become",
    }),
    skill: t({
      message: "A skill",
      context: "what an opportunity could become",
    }),
    change: t({
      message: "A change to an existing App",
      context: "what an opportunity could become",
    }),
    connection: t({
      message: "A connection only",
      context: "what an opportunity could become",
    }),
  };
  return form === null ? (
    <Badge size="sm" variant="outline">
      {t`Nothing proposed yet`}
    </Badge>
  ) : (
    <Badge size="sm" variant="secondary">
      {labels[form]}
    </Badge>
  );
};

/** Where an opportunity's evidence comes from, as its card says it. */
const BasisText = ({ basis }: { basis: OpportunityBasis }) => {
  if (basis === "observed") {
    return <Trans>Seen in the team&apos;s activity.</Trans>;
  }
  if (basis === "both") {
    return (
      <Trans>
        Described in the team&apos;s interviews, and seen in its activity.
      </Trans>
    );
  }
  return <Trans>Described in the team&apos;s interviews.</Trans>;
};

/** How long after the step before one comes, as people take it. */
const AfterText = ({ hours }: { hours: number }) => {
  const { t } = useLingui();
  return hours === 0
    ? t`Within the hour of the step before`
    : t`${plural(hours, {
        one: "# hour after the step before",
        other: "# hours after the step before",
      })}`;
};

/** One step seen, with when it comes and whether it copies data. */
const SeenStepItem = ({
  seen: { system, step, hoursAfter, copied },
}: {
  seen: SeenStep;
}) => (
  <li>
    <span {...stylex.props(styles.row)}>
      <Text as="span" size="sm">
        <Trans context="a system and a step taken in it">
          {system}: {step}
        </Trans>
      </Text>
      {copied ? (
        <Badge size="sm" variant="warning">
          <Trans>Copied from another system</Trans>
        </Badge>
      ) : null}
    </span>
    {hoursAfter === null ? null : (
      <Text size="xs" color="muted">
        <AfterText hours={hoursAfter} />
      </Text>
    )}
  </li>
);

/** What was seen of a routine in activity: its steps, and what some do instead. */
const SeenSection = ({ seen }: { seen: SeenRoutine }) => (
  <section {...stylex.props(styles.words)}>
    <Heading level={3} size="2xs">
      <Trans>Seen in activity</Trans>
    </Heading>
    <ol {...stylex.props(styles.steps)}>
      {seen.steps.map((step, at) => (
        <SeenStepItem key={`${at}:${step.system}:${step.step}`} seen={step} />
      ))}
    </ol>
    {seen.variants.length === 0 ? null : (
      <ul {...stylex.props(styles.plain)}>
        {seen.variants.map(({ after, system, step }) => {
          const position = after + 1;
          return (
            <li key={`${after}:${system}:${step}`}>
              <Text size="sm" color="muted">
                <Trans>
                  After step {position}, some go to {system}: {step}
                </Trans>
              </Text>
            </li>
          );
        })}
      </ul>
    )}
  </section>
);

/** Where what a team described and what it was seen doing differ, by system. */
const DiffersText = ({
  differs,
}: {
  differs: NonNullable<Opportunity["differs"]>;
}) => {
  const seenOnly = formatList(differs.seenOnly);
  // Null until a proposal says which systems the description names: then
  // nothing is said of those described and not seen, nor that they match.
  const toldOnlyList = differs.toldOnly ?? [];
  const toldOnly = formatList(toldOnlyList);
  if (
    differs.toldOnly !== null &&
    differs.seenOnly.length === 0 &&
    toldOnlyList.length === 0
  ) {
    return (
      <Text size="sm">
        <Trans>
          What was described and what was seen use the same systems.
        </Trans>
      </Text>
    );
  }
  return (
    <div {...stylex.props(styles.words)}>
      {differs.seenOnly.length === 0 ? null : (
        <Text size="sm">
          <Trans>Seen, but not described: {seenOnly}.</Trans>
        </Text>
      )}
      {toldOnlyList.length === 0 ? null : (
        <Text size="sm">
          <Trans>Described, but not seen: {toldOnly}.</Trans>
        </Text>
      )}
    </div>
  );
};

type Start = ReturnType<typeof useNewChat>["start"];

/** A workflow asks immediately. An App or skill opens an editable draft. */
const DraftAction = ({
  opportunity,
  start,
}: {
  opportunity: Opportunity;
  start: Start;
}) => {
  const { t, i18n } = useLingui();
  const { form, routine } = opportunity;
  if (form !== "app" && form !== "skill" && form !== "workflow") {
    return null;
  }
  // Named for its opportunity, so a list of the page's links tells them
  // apart; it starts with the words it shows.
  const title = titleOf(opportunity, i18n.locale);
  if (form === "workflow") {
    const blocked = start.reason !== undefined;
    return (
      <StarterTip reason={start.reason}>
        <Button
          aria-label={t`Start chat about “${title}”`}
          disabled={blocked}
          focusableWhenDisabled={blocked}
          size="sm"
          variant="outline"
          onClick={() =>
            start.send?.(briefOf(opportunity, "workflow", i18n), {
              kind: "workflow",
            })
          }
        >
          <Trans>Start chat</Trans>
        </Button>
      </StarterTip>
    );
  }
  const named = t({
    message: `Draft it for “${title}”`,
    context: "drafts what an opportunity proposes, named for it",
  });
  const label = t({
    message: "Draft it",
    context: "drafts what an opportunity proposes",
  });
  return (
    <Button aria-label={named} asChild size="sm" variant="outline">
      {form === "skill" ? (
        <Link search={{ opportunity: routine }} to="/brain/skills">
          {label}
        </Link>
      ) : (
        <Link search={{ opportunity: routine }} to="/apps/new">
          {label}
        </Link>
      )}
    </Button>
  );
};

/** A figure of an opportunity, or a dash for one not known. */
const figure = (value: number | null): string =>
  value === null ? "–" : formatDecimal(value);

/** One opportunity, as its card shows it. */
const OpportunityCard = ({
  start,
  opportunity,
  busy,
  onDismiss,
}: {
  opportunity: Opportunity;
  start: Start;
  busy: boolean;
  onDismiss: () => void;
}) => {
  const { t, i18n } = useLingui();
  const { steps, covers, setup, personApproves, seen, differs } = opportunity;
  const approves = new Set(personApproves);
  const systems = formatList(setup);
  const app = covers?.name ?? "";
  return (
    <Card asChild padding="lg">
      <li>
        <div {...stylex.props(styles.card)}>
          <div {...stylex.props(styles.head)}>
            <div {...stylex.props(styles.words)}>
              <Heading level={2} size="xs">
                {titleOf(opportunity, i18n.locale)}
              </Heading>
              <Text size="sm" color="muted">
                <BasisText basis={opportunity.basis} />
              </Text>
            </div>
            <FormTag form={opportunity.form} />
          </div>
          <StatGroup
            aria-label={t`What it takes now`}
            columns={2}
            items={[
              {
                label: t`Hours a week`,
                value: figure(opportunity.hoursPerWeek),
              },
              {
                label: t`Cases a week`,
                value: figure(opportunity.casesPerWeek),
                // Sized from people's own counts: the team's figure going by the quietest
                // person's count to the busiest's, or, for an older drawing, a quiet week to a busy one.
                ...(opportunity.casesRange === null ||
                opportunity.casesRange === undefined
                  ? {}
                  : {
                      change:
                        opportunity.casesRange.between === "people"
                          ? t`${figure(opportunity.casesRange.low)}–${figure(opportunity.casesRange.high)}, going by the quietest to the busiest person`
                          : t`${figure(opportunity.casesRange.low)}–${figure(opportunity.casesRange.high)}, quiet to busy week`,
                    }),
              },
            ]}
          />
          {covers === null ? null : (
            <Text size="sm">
              <Trans>
                Already covered by{" "}
                <TextLink asChild>
                  <Link params={{ app: covers.app }} to="/apps/$app">
                    {app}
                  </Link>
                </TextLink>
                : a change to it, nothing new.
              </Trans>
            </Text>
          )}
          {steps.length === 0 ? null : (
            <ol {...stylex.props(styles.steps)}>
              {steps.map((step, at) => (
                <li key={`${at}:${step}`}>
                  <span {...stylex.props(styles.row)}>
                    <Text as="span" size="sm">
                      {step}
                    </Text>
                    {approves.has(at + 1) ? (
                      <Badge size="sm" variant="warning">
                        <Trans>A person approves</Trans>
                      </Badge>
                    ) : null}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {setup.length === 0 ? null : (
            <Text size="sm">
              <Trans>Connect first: {systems}.</Trans>
            </Text>
          )}
          {seen === null ? null : <SeenSection seen={seen} />}
          {differs === null ? null : <DiffersText differs={differs} />}
          <div {...stylex.props(styles.row)}>
            <DraftAction opportunity={opportunity} start={start} />
            <Button
              disabled={busy}
              onClick={onDismiss}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t({
                message: "Hide for every admin",
                context:
                  "hides an opportunity for every admin until its evidence changes",
              })}
            </Button>
          </div>
        </div>
      </li>
    </Card>
  );
};

/** The opportunities an admin hid, each with a way to show it again. */
const Dismissed = ({
  dismissed,
  busy,
  onRestore,
}: {
  dismissed: readonly Opportunity[];
  busy: boolean;
  onRestore: (opportunity: Opportunity) => void;
}) => {
  const { t, i18n } = useLingui();
  return (
    <section {...stylex.props(styles.section)}>
      <Heading level={2} size="2xs">
        <Trans context="opportunities hidden for every admin">Hidden</Trans>
      </Heading>
      <Text size="sm" color="muted">
        <Trans>
          Hidden for every admin until their evidence changes, or until one of
          you shows them again.
        </Trans>
      </Text>
      <ItemGroup>
        {dismissed.map((opportunity, index) => (
          <Fragment key={opportunity.routine}>
            {index > 0 ? <ItemSeparator /> : null}
            <Item size="xs">
              <ItemContent>
                <ItemTitle>{titleOf(opportunity, i18n.locale)}</ItemTitle>
              </ItemContent>
              <ItemActions>
                <Button
                  disabled={busy}
                  onClick={() => {
                    onRestore(opportunity);
                  }}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {t({
                    message: "Show again",
                    context: "shows a hidden opportunity again for every admin",
                  })}
                </Button>
              </ItemActions>
            </Item>
          </Fragment>
        ))}
      </ItemGroup>
    </section>
  );
};

/**
 * The admin's Opportunities page, as its route read it
 * (`readOpportunities`); `reread` has the route read it again, and waits
 * for that.
 */
export const OpportunitiesPage = ({
  read,
  reread,
}: {
  read: Loaded<Opportunity[]>;
  reread: () => Promise<void>;
}) => {
  const core = useCore();
  const { start, composer } = useNewChat("page");
  const { i18n, t } = useLingui();
  // Whether each opportunity hidden or shown again on this page is hidden
  // now, by its routine, until the route has read them again: from then
  // on, as core says, which may differ (its evidence changed, another
  // admin showed it again).
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(
    new Map()
  );
  // The one hidden last on this page, with Undo, while core keeps it hidden.
  const [hidden, setHidden] = useState<Opportunity | undefined>();
  const [changedOn, setChangedOn] = useState(read);
  if (read !== changedOn) {
    setChangedOn(read);
    setChanged(new Map());
    const listed =
      read.state === "ready"
        ? read.data.find(({ routine }) => routine === hidden?.routine)
        : undefined;
    if (hidden !== undefined && listed?.dismissed !== true) {
      setHidden(undefined);
    }
  }
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | undefined>();

  /** Hides `opportunity` for every admin, or shows it again; one at a time. */
  const act = (opportunity: Opportunity, hide: boolean) => {
    if (busy) {
      return;
    }
    setBusy(true);
    setFailed(undefined);
    void (async () => {
      const refused = await acting(core, opportunity, hide);
      if (refused === undefined) {
        setHidden(hide ? opportunity : undefined);
        setChanged((now) => new Map(now).set(opportunity.routine, hide));
        // What core keeps now, for this page and for coming back to it:
        // nothing else is taken until it is read.
        await readAgain(reread);
      } else {
        setFailed(refused);
      }
      setBusy(false);
    })();
  };

  const all =
    read.state === "ready"
      ? read.data.map((each) => ({
          ...each,
          dismissed: changed.get(each.routine) ?? each.dismissed,
        }))
      : [];
  const open = all.filter(({ dismissed }) => !dismissed);
  const dismissed = all.filter(({ dismissed: hiddenNow }) => hiddenNow);
  // Said only while the one hidden last is hidden, as core lists it (or
  // as just asked): not once core says it is open again, nor while the
  // list can't be read.
  const stillHidden =
    hidden === undefined
      ? undefined
      : dismissed.find(({ routine }) => routine === hidden.routine);
  const hiddenTitle =
    stillHidden === undefined ? "" : titleOf(stillHidden, i18n.locale);

  return (
    <OpportunitiesFrame>
      {read.state === "ready" ? null : (
        <NotLoadedState heading="h2" page={read} reread={reread} />
      )}
      {failed === undefined ? null : <ErrorText>{failed}</ErrorText>}
      {composer.failure === undefined ? null : (
        <ErrorText>{composer.failure}</ErrorText>
      )}
      {stillHidden === undefined ? null : (
        <div {...stylex.props(styles.row)}>
          <Text as="span" size="sm">
            <Trans>
              {hiddenTitle} is hidden for every admin until its evidence
              changes.
            </Trans>
          </Text>
          <Button
            disabled={busy}
            onClick={() => {
              act(stillHidden, false);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {t({
              message: "Undo",
              context: "shows the opportunity just hidden again",
            })}
          </Button>
        </div>
      )}
      {read.state === "ready" && all.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle level={2}>
              <Trans>Nothing to automate yet</Trans>
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : null}
      {open.length > 0 ? (
        <ul {...stylex.props(styles.cards)}>
          {open.map((opportunity) => (
            <OpportunityCard
              start={start}
              busy={busy}
              key={opportunity.routine}
              onDismiss={() => {
                act(opportunity, true);
              }}
              opportunity={opportunity}
            />
          ))}
        </ul>
      ) : null}
      {dismissed.length > 0 ? (
        <Dismissed
          busy={busy}
          dismissed={dismissed}
          onRestore={(opportunity) => {
            act(opportunity, false);
          }}
        />
      ) : null}
    </OpportunitiesFrame>
  );
};
