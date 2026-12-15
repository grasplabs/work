/**
 * Personas: people a participant can play, each with three variants that
 * share the same data and differ only in behavior. Every edit is a new,
 * immutable revision; archiving hides a persona from new invitations and the
 * public site but keeps every revision and the interviews that used it.
 *
 * The list reads as a directory: who each persona is, how many facts it
 * holds and how often it was played, those last played or saved first or
 * by name. A persona's page leads with what it is now (its background and
 * facts by topic), then how its three variants were played, then its other
 * revisions, each a link to it as it was saved. Results and interviews link to the revision they used
 * (`?persona=…&revision=…`), which reads the same way but can't be edited.
 */
import type { LabRow, PersonaVersion } from "@grasp-os/shared/interview-lab";
import { personaVariants } from "@grasp-os/shared/interview-lab";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Meter } from "@grasp-os/ui/components/progress";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArchiveIcon,
  Icon,
  SearchIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { formatTime } from "../admin/format.ts";
import { PagePart } from "../admin/page-part.tsx";
import { plural, whole } from "../admin/words.ts";
import { Choice } from "./choice.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import type { Loaded, ResearchData } from "./load.ts";
import { ResearchLoad, ResearchPage, researchCrumb } from "./page.tsx";
import { PersonaEditor } from "./persona-editor.tsx";
import { DepthMix, PersonaFacts } from "./persona-facts.tsx";
import { kindWords, personasOf, usedRevision, variantWords } from "./words.ts";
import type { Persona } from "./words.ts";

const styles = stylex.create({
  // The page's actions side by side, one under the other on the narrowest phones (under 384px),
  // where side by side they would run past the page's edge.
  actions: {
    display: "flex",
    flexWrap: "wrap",
    flexDirection: { default: "row", "@media (width < 24rem)": "column" },
    alignItems: { default: "center", "@media (width < 24rem)": "flex-start" },
    gap: space["2"],
  },
  variants: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 14rem), 1fr))",
    gap: space["4"],
  },
  revision: { display: "grid", gap: space["6"], maxWidth: "48rem" },
  block: { display: "grid", gap: space["2"] },
  words: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  figure: { fontVariantNumeric: "tabular-nums" },
  share: { display: "grid", gap: space["2"] },
  find: { display: "grid", gap: space["3"] },
  toolbar: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 2fr) repeat(3, minmax(0, 1fr))",
      "@media (width < 56rem)": "minmax(0, 1fr)",
    },
    gap: space["2"],
  },
});

const profileOf = (persona: PersonaVersion) =>
  [persona.title, persona.company, persona.team, kindWords[persona.kind]]
    .filter(Boolean)
    .join(" · ");

const interviewsWords = (count: number) =>
  `${whole(count)} ${plural(count, "interview", "interviews")}`;

const factsWords = (count: number) =>
  `${whole(count)} ${plural(count, "fact", "facts")}`;

const sinceWords = (revision: PersonaVersion) =>
  `${formatTime(new Date(revision.createdAt))} UTC`;

const personasCrumbs = [
  researchCrumb,
  { label: "Personas", to: "/research/personas" },
] as const;

/** One revision as it was saved, never changed after: its background, then its facts by topic. */
const Revision = ({ revision }: { revision: PersonaVersion }) => (
  <div {...stylex.props(styles.revision)}>
    <div {...stylex.props(styles.block)}>
      <Text size="sm" weight="medium" color="default">
        Background
      </Text>
      <Text size="sm">
        <span {...stylex.props(styles.words)}>{revision.background}</span>
      </Text>
    </div>
    <div {...stylex.props(styles.block)}>
      <Text size="sm" weight="medium" color="default">
        <span {...stylex.props(styles.figure)}>
          {`Facts · ${whole(revision.facts.length)}`}
        </span>
      </Text>
      <DepthMix persona={revision} />
      <PersonaFacts persona={revision} />
    </div>
  </div>
);

/** Archives a persona: out of new invitations and the public site, once staff confirm. */
const Archive = ({
  persona,
  archived,
}: {
  persona: PersonaVersion;
  archived: () => void;
}) => (
  <ConfirmDialog
    trigger={
      <Button size="sm" variant="ghost">
        <Icon icon={ArchiveIcon} />
        Archive persona
      </Button>
    }
    title={`Archive ${persona.name}?`}
    description="It will no longer appear in new invitations or on the public sign-up page. Existing revisions and past interviews remain available."
    confirm="Archive persona"
    command={{
      action: "archivePersona",
      id: persona.id,
      version: persona.version,
    }}
    done={archived}
  />
);

/** How often each variant of a revision was played, as counts and as shares. */
const Variants = ({
  revision,
  rows,
}: {
  revision: PersonaVersion;
  rows: LabRow[];
}) => {
  const used = usedRevision(rows, revision);
  return (
    <PagePart
      title="Behavior variants"
      description="All three variants use the exact facts above; only the participant’s speaking style changes."
    >
      <div {...stylex.props(styles.variants)}>
        {personaVariants.map((variant) => {
          const count = used.filter(
            (row) => row.persona?.variant === variant
          ).length;
          const { label, cue } = variantWords[variant];
          return (
            <Card key={variant} variant="outline" size="sm">
              <CardHeader>
                <CardTitle>{label}</CardTitle>
                <CardDescription>{cue}</CardDescription>
              </CardHeader>
              <CardContent>
                <div {...stylex.props(styles.share)}>
                  <Text as="span" size="sm" color="default">
                    <span {...stylex.props(styles.figure)}>
                      {interviewsWords(count)}
                    </span>
                  </Text>
                  {used.length === 0 ? null : (
                    <Meter
                      size="sm"
                      value={count}
                      max={used.length}
                      aria-label={`${label}: share of this revision’s interviews`}
                      getAriaValueText={(value) =>
                        `${whole(value)} of ${interviewsWords(used.length)}`
                      }
                    />
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </PagePart>
  );
};

/** A way back to the persona as it is now. */
const ToCurrent = ({ persona }: { persona: PersonaVersion }) => (
  <Button asChild variant="outline" size="sm">
    <Link to="/research/personas" search={{ persona: persona.id }}>
      View current revision
    </Link>
  </Button>
);

/**
 * Every revision but the one shown, newest first, each a link to it as it
 * was saved. Read-only: only the current revision is edited.
 */
const History = ({
  persona,
  shown,
  rows,
}: {
  persona: Persona;
  shown: PersonaVersion;
  rows: LabRow[];
}) => {
  const others = persona.history.filter(
    (revision) => revision.version !== shown.version
  );
  return others.length === 0 ? null : (
    <PagePart
      title="Revision history"
      description="Saved revisions are immutable. Editing creates a new revision; past interviews always stay pinned to their original revision."
    >
      <ItemGroup separated>
        {others.map((revision) => (
          <Item key={revision.version} asChild showChevron size="sm">
            <Link
              to="/research/personas"
              search={{ persona: revision.id, revision: revision.version }}
            >
              <ItemContent>
                <ItemTitle>
                  {`Revision ${revision.version}`}
                  {revision.version === persona.current.version ? (
                    <Badge variant="outline" size="sm">
                      Current
                    </Badge>
                  ) : null}
                </ItemTitle>
                <ItemDescription>
                  {[
                    `Saved ${sinceWords(revision)}`,
                    factsWords(revision.facts.length),
                    interviewsWords(usedRevision(rows, revision).length),
                  ].join(" · ")}
                </ItemDescription>
              </ItemContent>
            </Link>
          </Item>
        ))}
      </ItemGroup>
    </PagePart>
  );
};

/** The persona as it is now: the one revision staff can edit or archive. */
const PersonaDetail = ({
  persona,
  rows,
  paused,
  refresh,
}: {
  persona: Persona;
  rows: LabRow[];
  paused: boolean;
  refresh: () => void;
}) => {
  const { current } = persona;
  return (
    <ResearchPage
      title={current.name}
      description={profileOf(current)}
      parents={personasCrumbs}
      paused={paused}
      action={
        current.archived ? null : (
          <div {...stylex.props(styles.actions)}>
            <Archive persona={current} archived={refresh} />
            <PersonaEditor persona={current} saved={refresh} />
          </div>
        )
      }
    >
      {current.archived ? (
        <Alert variant="info">
          <AlertTitle>This persona is archived</AlertTitle>
          <AlertDescription>
            It no longer appears in new invitations or on the public sign-up
            page. Existing revisions and past interviews remain available.
          </AlertDescription>
        </Alert>
      ) : null}
      <PagePart
        title={`Revision ${current.version}`}
        description={`${current.archived ? "Created" : "Active since"} ${sinceWords(current)} · ${interviewsWords(usedRevision(rows, current).length)}`}
        action={
          current.archived ? (
            <Badge variant="warning">Archived</Badge>
          ) : (
            <Badge variant="outline">Current</Badge>
          )
        }
      >
        <Revision revision={current} />
      </PagePart>
      <Variants revision={current} rows={rows} />
      <History persona={persona} shown={current} rows={rows} />
    </ResearchPage>
  );
};

/**
 * An earlier revision exactly as it was saved, as interviews pinned to it
 * used it: its own name, profile and facts. It can't be edited or archived;
 * the current revision is one press away.
 */
const PinnedRevision = ({
  persona,
  revision,
  rows,
  paused,
}: {
  persona: Persona;
  revision: PersonaVersion;
  rows: LabRow[];
  paused: boolean;
}) => {
  const { current } = persona;
  return (
    <ResearchPage
      title={revision.name}
      description={profileOf(revision)}
      parents={personasCrumbs}
      paused={paused}
      action={<ToCurrent persona={current} />}
    >
      <Alert variant="info">
        <AlertTitle>
          {`Earlier revision: ${revision.version} of ${current.version}`}
        </AlertTitle>
        <AlertDescription>
          {`You’re reading revision ${revision.version} as it was saved, as interviews pinned to it used it. It can’t be edited.${current.archived ? " This persona is archived." : ""}`}
        </AlertDescription>
      </Alert>
      <PagePart
        title={`Revision ${revision.version}`}
        description={`Saved ${sinceWords(revision)} · ${interviewsWords(usedRevision(rows, revision).length)}`}
        action={<Badge variant="secondary">Earlier revision</Badge>}
      >
        <Revision revision={revision} />
      </PagePart>
      <Variants revision={revision} rows={rows} />
      <History persona={persona} shown={revision} rows={rows} />
    </ResearchPage>
  );
};

/** A link to a revision that isn't there: said plainly, never another revision in its place. */
const MissingRevision = ({
  persona,
  revision,
  paused,
}: {
  persona: Persona | undefined;
  revision: number;
  paused: boolean;
}) => (
  <ResearchPage
    title={persona === undefined ? "Persona not found" : persona.current.name}
    parents={personasCrumbs}
    paused={paused}
  >
    <Empty align="start">
      <EmptyHeader>
        <EmptyMedia icon={SearchIcon} />
        <EmptyTitle>{`Revision ${revision} not found`}</EmptyTitle>
        <EmptyDescription>
          {persona === undefined
            ? "This persona doesn’t exist, so neither does this revision."
            : `${persona.current.name} has no revision ${revision}. Its latest is revision ${persona.current.version}.`}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {persona === undefined ? (
          <Button asChild variant="outline" size="sm">
            <Link to="/research/personas">All personas</Link>
          </Button>
        ) : (
          <ToCurrent persona={persona.current} />
        )}
      </EmptyContent>
    </Empty>
  </ResearchPage>
);

const PersonaList = ({
  title,
  description,
  personas,
  rows,
}: {
  title: string;
  description?: string;
  personas: Persona[];
  rows: LabRow[];
}) => (
  <PagePart title={title} description={description}>
    <ItemGroup separated>
      {personas.map(({ current, history }) => (
        <Item key={current.id} asChild showChevron>
          <Link to="/research/personas" search={{ persona: current.id }}>
            <ItemMedia align="center">
              <Avatar name={current.name} size="sm" decorative>
                <AvatarFallback />
              </Avatar>
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{current.name}</ItemTitle>
              <ItemDescription>
                {[
                  profileOf(current),
                  `revision ${current.version}`,
                  interviewsWords(
                    history.reduce(
                      (sum, revision) =>
                        sum + usedRevision(rows, revision).length,
                      0
                    )
                  ),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </ItemDescription>
            </ItemContent>
          </Link>
        </Item>
      ))}
    </ItemGroup>
  </PagePart>
);

/** What a persona is for, shown while there is none. */
const FirstPersona = ({ created }: { created: () => void }) => (
  <Empty align="start">
    <EmptyHeader>
      <EmptyMedia icon={UsersIcon} />
      <EmptyTitle>No personas yet</EmptyTitle>
      <EmptyDescription>
        Create a persona to test how Stephen handles the exact same person when
        they are open, reserved, or distracted.
      </EmptyDescription>
    </EmptyHeader>
    <EmptyContent>
      <PersonaEditor saved={created} />
    </EmptyContent>
  </Empty>
);

type Shown = "active" | "archived" | "all";
type Focus = "all" | PersonaVersion["kind"];
type Order = "recent" | "name";

/** When the persona was last used or saved: its latest interview, or its current revision if newer. */
const lastActive = ({ current }: Persona, rows: readonly LabRow[]) =>
  Math.max(
    current.createdAt,
    ...rows.flatMap((row) =>
      row.persona?.id === current.id ? [row.createdAt] : []
    )
  );

/** Whether the persona's name or profile holds every word of the search. */
const matches = ({ current }: Persona, query: string): boolean => {
  const text = [current.name, current.title, current.company, current.team]
    .join(" ")
    .toLocaleLowerCase();
  return query
    .toLocaleLowerCase()
    .split(/\s+/u)
    .every((word) => text.includes(word));
};

const Directory = ({
  data,
  refresh,
}: {
  data: ResearchData;
  refresh: () => void;
}) => {
  const navigate = useNavigate();
  const personas = personasOf(data.personas);
  const active = personas.filter(({ current }) => !current.archived);
  const archived = personas.filter(({ current }) => current.archived);
  const [query, setQuery] = useState("");
  const [focus, setFocus] = useState<Focus>("all");
  // Recent first, so the personas in use are at hand; the rest follow by name.
  const [order, setOrder] = useState<Order>("recent");
  const [shown, setShown] = useState<Shown>(
    active.length > 0 ? "active" : "all"
  );
  // A new persona is active: every filter is cleared, so it shows in the list.
  const created = () => {
    setQuery("");
    setFocus("all");
    setShown("active");
    refresh();
    void navigate({ to: "/research/personas" });
  };
  const words = query.trim();
  const kept = (list: Persona[]) => {
    const found = list.filter(
      (persona) =>
        (focus === "all" || persona.current.kind === focus) &&
        (words === "" || matches(persona, words))
    );
    // A stable sort: personas as recent as each other keep their order by name.
    return order === "name"
      ? found
      : found.toSorted(
          (a, b) => lastActive(b, data.rows) - lastActive(a, data.rows)
        );
  };
  const keptActive = shown === "archived" ? [] : kept(active);
  const keptArchived = shown === "active" ? [] : kept(archived);
  const inView = { active, archived, all: personas }[shown].length;
  const found = keptActive.length + keptArchived.length;
  const filtered = words !== "" || focus !== "all";
  const clear = () => {
    setQuery("");
    setFocus("all");
  };
  return (
    <ResearchPage
      title="Interviews"
      description="Fictional roles participants can play. Every persona runs across Open, Reserved, and Distracted variants using the same facts."
      paused={data.settings.paused}
      action={personas.length === 0 ? null : <PersonaEditor saved={created} />}
    >
      {personas.length === 0 ? (
        <FirstPersona created={created} />
      ) : (
        <div {...stylex.props(styles.find)}>
          <search {...stylex.props(styles.toolbar)}>
            <Input
              type="search"
              aria-label="Search personas"
              placeholder="Search name, job title, company, or team"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
            />
            <Choice
              label="Filter by focus"
              items={[
                { value: "all", label: "All focuses" },
                { value: "own", label: kindWords.own },
                { value: "lead", label: kindWords.lead },
              ]}
              value={focus}
              onValueChange={(next) => {
                setFocus(next === "own" || next === "lead" ? next : "all");
              }}
            />
            <Choice
              label="Show"
              items={[
                {
                  value: "active",
                  label: `Active · ${whole(active.length)}`,
                },
                {
                  value: "archived",
                  label: `Archived · ${whole(archived.length)}`,
                },
                { value: "all", label: `All · ${whole(personas.length)}` },
              ]}
              value={shown}
              onValueChange={(next) => {
                setShown(
                  next === "active" || next === "archived" ? next : "all"
                );
              }}
            />
            <Choice
              label="Sort"
              items={[
                { value: "recent", label: "Recent first" },
                { value: "name", label: "Name A to Z" },
              ]}
              value={order}
              onValueChange={(next) => {
                setOrder(next === "name" ? "name" : "recent");
              }}
            />
          </search>
          <Text size="sm" color="muted">
            <output {...stylex.props(styles.figure)}>
              {filtered
                ? `${whole(found)} of ${whole(inView)} ${plural(inView, "persona", "personas")} ${plural(found, "matches", "match")}`
                : `${whole(inView)} ${plural(inView, "persona", "personas")}`}
            </output>
          </Text>
        </div>
      )}
      {personas.length > 0 && found === 0 ? (
        <Empty align="start" size="sm">
          <EmptyHeader>
            <EmptyMedia icon={SearchIcon} />
            <EmptyTitle>
              {filtered ? "No personas match" : `No ${shown} personas`}
            </EmptyTitle>
            <EmptyDescription>
              {filtered
                ? "Try another name, job title, company, or team, or clear the filters."
                : "Show all personas to see the rest."}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            {filtered ? (
              <Button variant="outline" size="sm" onClick={clear}>
                Clear filters
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setShown("all");
                }}
              >
                Show all personas
              </Button>
            )}
          </EmptyContent>
        </Empty>
      ) : null}
      {keptActive.length > 0 ? (
        <PersonaList
          title="Active personas"
          personas={keptActive}
          rows={data.rows}
        />
      ) : null}
      {keptArchived.length > 0 ? (
        <PersonaList
          title="Archived personas"
          description="Not offered for new invitations or on the public sign-up page. Their revisions and past interviews remain available."
          personas={keptArchived}
          rows={data.rows}
        />
      ) : null}
    </ResearchPage>
  );
};

/**
 * The directory, a persona as it is now, or, with `revision`, that revision
 * exactly as it was saved. A revision that isn't there says so: it never
 * stands in for another.
 */
export const Personas = ({
  loaded,
  persona,
  revision,
}: {
  loaded: Loaded;
  persona: string | undefined;
  revision: number | undefined;
}) => (
  <ResearchLoad loaded={loaded} title="Interviews">
    {(data, refresh) => {
      const chosen = personasOf(data.personas).find(
        ({ current }) => current.id === persona
      );
      const { paused } = data.settings;
      if (revision !== undefined) {
        const pinned = chosen?.history.find(
          (each) => each.version === revision
        );
        if (chosen === undefined || pinned === undefined) {
          return (
            <MissingRevision
              persona={chosen}
              revision={revision}
              paused={paused}
            />
          );
        }
        if (pinned.version !== chosen.current.version) {
          return (
            <PinnedRevision
              persona={chosen}
              revision={pinned}
              rows={data.rows}
              paused={paused}
            />
          );
        }
      }
      return chosen === undefined ? (
        <Directory data={data} refresh={refresh} />
      ) : (
        <PersonaDetail
          persona={chosen}
          rows={data.rows}
          paused={paused}
          refresh={refresh}
        />
      );
    }}
  </ResearchLoad>
);
