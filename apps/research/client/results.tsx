import type { Assessment, PersonaBrief } from "@grasp-os/shared/interview-lab";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Card, CardTitle } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowLeftIcon, Icon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { GraspLogo } from "../../web/src/connections/brand-logos.ts";
import { ErrorText } from "../../web/src/error-text.tsx";
import { formatDate, formatList, formatNumber } from "../../web/src/format.ts";
import { useInterviewWords } from "../../web/src/interview/words.ts";
import { useLoaded } from "./loaded.ts";
import { anotherInterview } from "./routes.ts";
import { siteName } from "./site.tsx";
import { variantWords } from "./words.ts";
import type { WorkFact, WorkPart } from "./work-map.ts";
import { workMap } from "./work-map.ts";

// A participant's own results, once their interview is complete: a short
// summary on the interview's thanks screen, and a report of its own to read
// or print. Only what the review found: the score is left out while there is
// none, and nothing is estimated in its place. A fictional person whose facts
// carry depths also gets the weighted score beside the raw one; an older
// interview keeps its raw score alone. Both are about what the interviewer
// captured. The review's estimates of how the role was played are staff's
// alone and never reach this page. Someone who talked about their own work
// also gets the facts they approved as a map of that work; the review's
// suggestions are marked as advice.

const PRINT = "@media print";

const styles = stylex.create({
  summary: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
  },
  report: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    width: "100%",
    maxWidth: "44rem",
    marginInline: "auto",
    boxSizing: "border-box",
    paddingInline: { default: space["4"], [media.sm]: space["10"], [PRINT]: 0 },
    paddingBlock: { default: space["6"], [media.sm]: space["10"], [PRINT]: 0 },
    minHeight: "100svh",
    backgroundColor: colors.background,
  },
  bar: {
    display: { default: "flex", [PRINT]: "none" },
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: space["3"],
  },
  brand: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    [iconVars.size]: "21px",
  },
  head: { display: "flex", flexDirection: "column", gap: space["3"] },
  part: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    breakInside: "avoid",
  },
  score: { minWidth: "12rem" },
  facts: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    paddingInlineStart: space["6"],
  },
  map: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.sm]: "repeat(2, minmax(0, 1fr))",
      [PRINT]: "repeat(2, minmax(0, 1fr))",
    },
    gap: space["3"],
  },
  card: { breakInside: "avoid" },
  items: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  item: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["2"],
    rowGap: space["1"],
  },
  next: {
    display: { default: "flex", [PRINT]: "none" },
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["3"],
  },
  persona: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    padding: space["4"],
    borderRadius: radius.lg,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    breakInside: "avoid",
  },
});

/**
 * The review's score. For a fictional person it is said to be about the
 * interviewer, not the participant; with the facts' depths, the weighted
 * score stands beside the raw one, and its weights are named.
 */
const Score = ({
  assessment: { score, weightedScore },
  fictional,
}: {
  assessment: Assessment;
  fictional: boolean;
}) => {
  const { t } = useLingui();
  if (score === null) {
    return null;
  }
  if (!fictional || weightedScore === undefined) {
    return (
      <>
        <Stat
          label={t`Score out of 100`}
          value={formatNumber(score)}
          style={styles.score}
        />
        {fictional ? (
          <Text size="sm" color="muted">
            {t`This score is about how much the interviewer found out, not about you.`}
          </Text>
        ) : null}
      </>
    );
  }
  return (
    <>
      <StatGroup aria-label={t`Scores out of 100`} columns={2}>
        <Stat label={t`Raw score`} value={formatNumber(score)} />
        <Stat label={t`Weighted score`} value={formatNumber(weightedScore)} />
      </StatGroup>
      <Text size="sm" color="muted">
        {t`Both are out of 100 and measure what the interviewer captured, not you. The raw score counts every fact once. The weighted score counts surface facts 1×, facts about how the work runs 2× and hidden know-how 3×.`}
      </Text>
    </>
  );
};

/** What the interviewer found, against the fictional person's facts; or, for one's own work, what it learned. */
const Found = ({
  assessment,
  fictional,
}: {
  assessment: Assessment;
  fictional: boolean;
}) => {
  const found = assessment.discovered.length;
  const total = found + assessment.missed.length;
  return (
    <Text>
      {fictional
        ? plural(total, {
            one: `The interviewer found ${found} of # fact.`,
            other: `The interviewer found ${found} of # facts.`,
          })
        : plural(found, {
            one: "The interviewer noted # fact about your work.",
            other: "The interviewer noted # facts about your work.",
          })}
    </Text>
  );
};

/** The results as loaded once, with a way to load them again. */
const Loaded = ({
  load,
  persona,
  onReport,
  again,
}: {
  load: () => Promise<Assessment | null>;
  persona?: PersonaBrief;
  onReport: (assessment: Assessment) => void;
  again: () => void;
}) => {
  const { t } = useLingui();
  const results = useLoaded(load);
  if (results === undefined) {
    return <Spinner size="lg" aria-label={t`Loading your results…`} />;
  }
  if (results === null || results === "failed") {
    return (
      <div {...stylex.props(styles.summary)}>
        <ErrorText>
          {results === null
            ? t`Your results show once your interview is complete.`
            : t`Your results couldn’t load. Try again.`}
        </ErrorText>
        <Button variant="outline" onClick={again}>
          {t`Try again`}
        </Button>
      </div>
    );
  }
  return (
    <section {...stylex.props(styles.summary)} aria-live="polite">
      <Heading level={2} size="sm">
        {t`Your results`}
      </Heading>
      {results.pending || (persona !== undefined && results.score === null) ? (
        <>
          <Text>
            {results.pending
              ? t`Grasp is still reviewing your interview. This usually takes a few minutes.`
              : t`Your interview is saved. We couldn’t score the interviewer. You can check again later.`}
          </Text>
          <Button variant="outline" onClick={again}>
            {t`Check again`}
          </Button>
        </>
      ) : (
        <>
          <Score assessment={results} fictional={persona !== undefined} />
          <Found assessment={results} fictional={persona !== undefined} />
          <Button
            onClick={() => {
              onReport(results);
            }}
          >
            {t`View your report`}
          </Button>
        </>
      )}
    </section>
  );
};

/** On the thanks screen: the score and the count, and the way to the full report. */
export const ResultsSummary = ({
  load,
  persona,
  onReport,
}: {
  load: () => Promise<Assessment | null>;
  persona?: PersonaBrief;
  onReport: (assessment: Assessment) => void;
}) => {
  const [attempt, setAttempt] = useState(0);
  return (
    <Loaded
      key={attempt}
      load={load}
      persona={persona}
      onReport={onReport}
      again={() => {
        setAttempt((previous) => previous + 1);
      }}
    />
  );
};

const Facts = ({
  title,
  facts,
  note,
}: {
  title: string;
  facts: string[];
  /** A line under the title: what the list is, and what it is not. */
  note?: string;
}) =>
  facts.length === 0 ? null : (
    <section {...stylex.props(styles.part)}>
      <Heading level={2} size="xs">
        {title}
      </Heading>
      {note === undefined ? null : (
        <Text size="sm" color="muted">
          {note}
        </Text>
      )}
      <ul {...stylex.props(styles.facts)}>
        {facts.map((fact) => (
          <li key={fact}>
            <Text>{fact}</Text>
          </li>
        ))}
      </ul>
    </section>
  );

const Played = ({ persona }: { persona: PersonaBrief }) => {
  const { t, i18n } = useLingui();
  const role = formatList(
    [persona.title, persona.team, persona.company].filter((part) => part !== "")
  );
  const manner = i18n._(variantWords[persona.variant]);
  return (
    <section {...stylex.props(styles.persona)}>
      <Heading level={2} size="xs">
        {t`Who you played`}
      </Heading>
      <Text weight="medium" color="default">
        {persona.name}
      </Text>
      {role === "" ? null : <Text size="sm">{role}</Text>}
      <div>
        <Badge variant="outline">{t`Manner: ${manner}`}</Badge>
      </div>
    </section>
  );
};

/** Their own work as the facts they approved, by part, each fact with the kind it was marked as. */
const WorkMap = ({ work }: { work: readonly WorkFact[] }) => {
  const { t } = useLingui();
  const { tag } = useInterviewWords();
  const titles: Record<WorkPart, string> = {
    tasks: t`Tasks`,
    tools: t`Tools`,
    handoffs: t`Handoffs`,
    bottlenecks: t`Bottlenecks`,
    dependencies: t`Dependencies`,
    wishes: t`Wishes`,
  };
  return (
    <section {...stylex.props(styles.part)}>
      <Heading level={2} size="xs">
        {t`Your work map`}
      </Heading>
      <Text size="sm" color="muted">
        {t`Built only from the facts you approved, grouped by kind. It doesn’t show order, timing or cause.`}
      </Text>
      <div {...stylex.props(styles.map)}>
        {workMap(work).map(({ part, facts }) => (
          <div key={part} {...stylex.props(styles.card)}>
            <Card asChild variant="outline" size="sm">
              <section>
                <CardTitle level={3}>{titles[part]}</CardTitle>
                <ul {...stylex.props(styles.items)}>
                  {facts.map((fact, index) => (
                    // The same words can be said twice: the place tells them apart.
                    <li key={index} {...stylex.props(styles.item)}>
                      <Badge variant="secondary" size="sm">
                        {tag[fact.tag]}
                      </Badge>
                      <Text size="sm" color="default">
                        {fact.text}
                      </Text>
                    </li>
                  ))}
                </ul>
              </section>
            </Card>
          </div>
        ))}
      </div>
    </section>
  );
};

/** The participant's report, on a page of its own so it prints whole. */
export const Report = ({
  assessment,
  persona,
  at,
  onBack,
}: {
  assessment: Assessment;
  persona?: PersonaBrief;
  /** When the report was opened, the date it is prepared on. */
  at: number;
  onBack: () => void;
}) => {
  const { t } = useLingui();
  const date = formatDate(at);
  const fictional = persona !== undefined;
  const work = fictional ? [] : (assessment.work ?? []);
  const mapped = workMap(work).length > 0;
  return (
    <article {...stylex.props(styles.report)}>
      <div {...stylex.props(styles.bar)}>
        <Button variant="ghost" onClick={onBack}>
          <Icon icon={ArrowLeftIcon} />
          {t`Back`}
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            window.print();
          }}
        >
          {t`Print or save as PDF`}
        </Button>
      </div>
      <header {...stylex.props(styles.head)}>
        <span {...stylex.props(styles.brand)}>
          <Icon icon={GraspLogo} />
          <Text as="span" weight="medium" color="default">
            {siteName}
          </Text>
        </span>
        <Heading level={1} size="lg">
          {t`Your interview report`}
        </Heading>
        <Text color="muted">{t`Prepared on ${date}`}</Text>
      </header>
      {persona === undefined ? (
        <Text>{t`You talked about your own work.`}</Text>
      ) : (
        <Played persona={persona} />
      )}
      <section {...stylex.props(styles.part)}>
        <Heading level={2} size="xs">
          {t`Result`}
        </Heading>
        <Score assessment={assessment} fictional={fictional} />
        <Found assessment={assessment} fictional={fictional} />
      </section>
      {mapped ? (
        <WorkMap work={work} />
      ) : (
        <Facts
          title={
            fictional
              ? t`Facts the interviewer found`
              : t`What the interviewer noted`
          }
          facts={assessment.discovered}
        />
      )}
      <Facts
        title={t`Facts the interviewer missed`}
        facts={assessment.missed}
      />
      <Facts
        title={t`Suggestions`}
        facts={assessment.suggestions}
        note={t`Advice from Grasp’s review, not something said in the interview. Weigh it against what you know.`}
      />
      <div {...stylex.props(styles.next)}>
        <Text size="sm">
          {t`Something wrong or missing? Go back and tell us in your feedback.`}
        </Text>
        {fictional ? (
          <Button variant="outline" asChild>
            <a
              href={anotherInterview(location.origin)}
            >{t`Try another role`}</a>
          </Button>
        ) : null}
      </div>
      <Text size="sm" color="muted">
        {t`You can delete your interview and any recording from your private link.`}
      </Text>
    </article>
  );
};
