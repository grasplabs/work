/**
 * Personas: people a participant can play, each with three variants that
 * share the same data and differ only in behavior. Every edit is a new,
 * immutable revision; archiving hides a persona from new invites and the
 * public site but keeps every revision and the interviews that used it.
 *
 * The list reads as a directory: who each persona is, how many facts it
 * holds and how often it was played. A persona's page leads with what it
 * is now (its background and facts, with how they spread over the depths),
 * then how its three variants were played, then its earlier revisions.
 */
import type { LabRow, PersonaVersion } from "@grasp-os/shared/interview-lab";
import { personaVariants } from "@grasp-os/shared/interview-lab";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@grasp-os/ui/components/accordion";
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
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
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
import { ConfirmDialog } from "./confirm-dialog.tsx";
import type { Loaded, ResearchData } from "./load.ts";
import { ResearchLoad, ResearchPage, researchCrumb } from "./page.tsx";
import { PersonaEditor } from "./persona-editor.tsx";
import { DepthMix, PersonaFacts } from "./persona-facts.tsx";
import { kindWords, personasOf, usedRevision, variantWords } from "./words.ts";
import type { Persona } from "./words.ts";

const styles = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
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
      default: "minmax(0, 2fr) repeat(2, minmax(0, 1fr))",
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

const sinceWords = (revision: PersonaVersion) =>
  `${formatTime(new Date(revision.createdAt))} UTC`;

/** One revision as it was saved: never changed after. */
const Revision = ({
  revision,
  showProfile = true,
}: {
  revision: PersonaVersion;
  /** The job, company and team, which the page's header says for the current one. */
  showProfile?: boolean;
}) => (
  <div {...stylex.props(styles.revision)}>
    {showProfile ? (
      <Text size="sm" color="muted">
        {profileOf(revision)}
      </Text>
    ) : null}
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
        Facts (
        <span {...stylex.props(styles.figure)}>
          {whole(revision.facts.length)}
        </span>
        )
      </Text>
      <DepthMix persona={revision} />
      <PersonaFacts persona={revision} />
    </div>
  </div>
);

/** Archives a persona: out of new invites and the public site, once staff confirm. */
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
    description="It will no longer appear in new invites or on the public sign-up page. Existing revisions and past interviews remain available."
    confirm="Archive persona"
    command={{
      action: "archivePersona",
      id: persona.id,
      version: persona.version,
    }}
    done={archived}
  />
);

/** How often each variant of the current revision was played, as counts and as shares. */
const Variants = ({
  current,
  rows,
}: {
  current: PersonaVersion;
  rows: LabRow[];
}) => {
  const used = usedRevision(rows, current);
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
  const { current, history } = persona;
  const earlier = history.filter(
    (revision) => revision.version !== current.version
  );
  return (
    <ResearchPage
      title={current.name}
      description={profileOf(current)}
      parents={[researchCrumb, { label: "Personas", to: "/research/personas" }]}
      paused={paused}
      action={
        current.archived ? null : (
          <div {...stylex.props(styles.row)}>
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
            It no longer appears in new invites or on the public sign-up page.
            Existing revisions and past interviews remain available.
          </AlertDescription>
        </Alert>
      ) : null}
      <PagePart
        title={`Revision ${current.version}`}
        description={`${current.archived ? "Created" : "Active since"} ${sinceWords(current)} · ${interviewsWords(usedRevision(rows, current).length)}`}
        action={
          current.archived ? <Badge variant="warning">Archived</Badge> : null
        }
      >
        <Revision revision={current} showProfile={false} />
      </PagePart>
      <Variants current={current} rows={rows} />
      {earlier.length === 0 ? null : (
        <PagePart
          title="Revision history"
          description="Saved revisions are immutable. Editing creates a new revision; past interviews always stay pinned to their original revision."
        >
          <Accordion multiple>
            {earlier.map((revision) => (
              <AccordionItem
                key={revision.version}
                value={String(revision.version)}
              >
                <AccordionTrigger>
                  {`Revision ${revision.version} · ${sinceWords(revision)} · ${interviewsWords(usedRevision(rows, revision).length)}`}
                </AccordionTrigger>
                <AccordionContent>
                  <Revision revision={revision} />
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </PagePart>
      )}
    </ResearchPage>
  );
};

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
                  `rev ${current.version}`,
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
  const [shown, setShown] = useState<Shown>(
    active.length > 0 ? "active" : "all"
  );
  const created = () => {
    refresh();
    void navigate({ to: "/research/personas" });
  };
  const words = query.trim();
  const kept = (list: Persona[]) =>
    list.filter(
      (persona) =>
        (focus === "all" || persona.current.kind === focus) &&
        (words === "" || matches(persona, words))
    );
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
            <NativeSelect
              aria-label="Filter by focus"
              value={focus}
              onChange={(event) => {
                const next = event.target.value;
                setFocus(next === "own" || next === "lead" ? next : "all");
              }}
            >
              <NativeSelectOption value="all">All focuses</NativeSelectOption>
              <NativeSelectOption value="own">
                {kindWords.own}
              </NativeSelectOption>
              <NativeSelectOption value="lead">
                {kindWords.lead}
              </NativeSelectOption>
            </NativeSelect>
            <NativeSelect
              aria-label="Show"
              value={shown}
              onChange={(event) => {
                const next = event.target.value;
                setShown(
                  next === "active" || next === "archived" ? next : "all"
                );
              }}
            >
              <NativeSelectOption value="active">
                {`Active (${whole(active.length)})`}
              </NativeSelectOption>
              <NativeSelectOption value="archived">
                {`Archived (${whole(archived.length)})`}
              </NativeSelectOption>
              <NativeSelectOption value="all">
                {`All (${whole(personas.length)})`}
              </NativeSelectOption>
            </NativeSelect>
          </search>
          <Text size="sm" color="muted">
            <output {...stylex.props(styles.figure)}>
              {filtered
                ? `${whole(found)} of ${whole(inView)} ${plural(inView, "persona", "personas")} match`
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
          description="Not offered for new invites or on the public sign-up page. Their revisions and past interviews remain available."
          personas={keptArchived}
          rows={data.rows}
        />
      ) : null}
    </ResearchPage>
  );
};

export const Personas = ({
  loaded,
  persona,
}: {
  loaded: Loaded;
  persona: string | undefined;
}) => (
  <ResearchLoad loaded={loaded} title="Interviews">
    {(data, refresh) => {
      const chosen = personasOf(data.personas).find(
        ({ current }) => current.id === persona
      );
      return chosen === undefined ? (
        <Directory data={data} refresh={refresh} />
      ) : (
        <PersonaDetail
          persona={chosen}
          rows={data.rows}
          paused={data.settings.paused}
          refresh={refresh}
        />
      );
    }}
  </ResearchLoad>
);
