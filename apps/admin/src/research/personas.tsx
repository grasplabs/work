/**
 * Personas: people a participant can play, each with three variants that
 * share the same data and differ only in behavior. Every edit is a new,
 * immutable revision; archiving hides a persona from new invites and the
 * public site but keeps every revision and the interviews that used it.
 */
import type { LabRow, PersonaVersion } from "@grasp-os/shared/interview-lab";
import { personaVariants } from "@grasp-os/shared/interview-lab";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@grasp-os/ui/components/accordion";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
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
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { ArchiveIcon, Icon, UsersIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { formatTime } from "../admin/format.ts";
import { PagePart, PartNote } from "../admin/page-part.tsx";
import { plural } from "../admin/words.ts";
import type { Loaded, ResearchData } from "./load.ts";
import { requestLab } from "./manage.ts";
import { ResearchLoad, ResearchPage, researchCrumb } from "./page.tsx";
import { PersonaEditor } from "./persona-editor.tsx";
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
    gridTemplateColumns: {
      default: "repeat(3, minmax(0, 1fr))",
      "@media (width < 56rem)": "minmax(0, 1fr)",
    },
    gap: space["4"],
  },
  revision: { display: "grid", gap: space["4"], maxWidth: "48rem" },
  facts: {
    display: "grid",
    gap: space["2"],
    margin: 0,
    paddingInlineStart: space["5"],
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  words: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});

const profileOf = (persona: PersonaVersion) =>
  [persona.title, persona.company, persona.team, kindWords[persona.kind]]
    .filter(Boolean)
    .join(" · ");

const interviewsWords = (count: number) =>
  `${count} ${plural(count, "interview", "interviews")}`;

/** One revision as it was saved: never changed after. */
const Revision = ({ revision }: { revision: PersonaVersion }) => (
  <div {...stylex.props(styles.revision)}>
    <Text size="sm" color="muted">
      {profileOf(revision)}
    </Text>
    <div>
      <Text size="sm" weight="medium">
        Background
      </Text>
      <Text size="sm">
        <span {...stylex.props(styles.words)}>{revision.background}</span>
      </Text>
    </div>
    <div>
      <Text size="sm" weight="medium">
        {`Facts (${revision.facts.length})`}
      </Text>
      <ol {...stylex.props(styles.facts)}>
        {revision.facts.map((fact, index) => (
          <li key={`${index}-${fact}`}>{fact}</li>
        ))}
      </ol>
    </div>
  </div>
);

const Archive = ({
  persona,
  archived,
}: {
  persona: PersonaVersion;
  archived: () => void;
}) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    const result = await requestLab({
      action: "archivePersona",
      id: persona.id,
      version: persona.version,
    });
    setBusy(false);
    if (result.type === "error") {
      setError(result.message);
      return;
    }
    setOpen(false);
    archived();
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          setOpen(next);
          setError(null);
        }
      }}
    >
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="ghost">
          <Icon icon={ArchiveIcon} />
          Remove persona
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{`Remove ${persona.name}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            It won’t be offered for new invites or on the public site. Every
            revision and the interviews that used them stay available here.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error === null ? null : (
          <Alert variant="destructive">
            <AlertTitle>{error}</AlertTitle>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel
            disabled={busy}
            onClick={() => {
              setOpen(false);
            }}
          >
            Cancel
          </AlertDialogCancel>
          <Button
            disabled={busy}
            variant="destructive"
            onClick={() => {
              void confirm();
            }}
          >
            Remove persona
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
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
      <PagePart
        title={`Revision ${current.version}`}
        description={`Current since ${formatTime(new Date(current.createdAt))} UTC · ${interviewsWords(usedRevision(rows, current).length)}`}
        action={
          current.archived ? <Badge variant="warning">Removed</Badge> : null
        }
      >
        <Revision revision={current} />
      </PagePart>
      <PagePart
        title="Variants"
        description="Every variant uses the same data above. Only how the participant behaves differs."
      >
        <div {...stylex.props(styles.variants)}>
          {personaVariants.map((variant) => (
            <Card key={variant} variant="outline" size="sm">
              <CardHeader>
                <CardTitle>{variantWords[variant].label}</CardTitle>
                <CardDescription>{variantWords[variant].cue}</CardDescription>
              </CardHeader>
              <CardContent>
                <PartNote>
                  {interviewsWords(
                    usedRevision(rows, current).filter(
                      (row) => row.persona?.variant === variant
                    ).length
                  )}
                </PartNote>
              </CardContent>
            </Card>
          ))}
        </div>
      </PagePart>
      <PagePart
        title="History"
        description="Revisions can’t be changed. Editing saves a new revision, and each interview keeps the revision it was invited with."
      >
        <Accordion multiple>
          {history.map((revision) => (
            <AccordionItem
              key={revision.version}
              value={String(revision.version)}
            >
              <AccordionTrigger>
                {`Revision ${revision.version} · ${formatTime(new Date(revision.createdAt))} UTC · ${interviewsWords(usedRevision(rows, revision).length)}`}
              </AccordionTrigger>
              <AccordionContent>
                <Revision revision={revision} />
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </PagePart>
    </ResearchPage>
  );
};

const PersonaList = ({
  title,
  personas,
  rows,
}: {
  title: string;
  personas: Persona[];
  rows: LabRow[];
}) => (
  <PagePart title={title}>
    <ItemGroup separated>
      {personas.map(({ current, history }) => (
        <Item key={current.id} asChild showChevron>
          <Link to="/research/personas" search={{ persona: current.id }}>
            <ItemContent>
              <ItemTitle>{current.name}</ItemTitle>
              <ItemDescription>
                {[
                  profileOf(current),
                  `Revision ${current.version}`,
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
  const removed = personas.filter(({ current }) => current.archived);
  return (
    <ResearchPage
      title="Research"
      description="People a participant can play. Each persona has an open, a reserved and a distracted variant with identical data."
      paused={data.settings.paused}
      action={
        <PersonaEditor
          saved={() => {
            refresh();
            void navigate({ to: "/research/personas" });
          }}
        />
      }
    >
      {personas.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia icon={UsersIcon} />
            <EmptyTitle>No personas yet</EmptyTitle>
            <EmptyDescription>
              Create a persona to compare how the interviewer handles the same
              person when they are open, reserved or distracted.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
      {active.length > 0 ? (
        <PersonaList title="Personas" personas={active} rows={data.rows} />
      ) : null}
      {removed.length > 0 ? (
        <PersonaList title="Removed" personas={removed} rows={data.rows} />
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
  <ResearchLoad loaded={loaded} title="Research">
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
