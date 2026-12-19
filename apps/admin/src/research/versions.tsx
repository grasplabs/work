/**
 * Interviewer versions: the ElevenLabs agents participants talk to, each
 * kept with the configuration recorded when staff added it, so results
 * stay comparable. Adding one happens in one progressive dialog: choose the
 * agent, let Grasp verify its privacy settings with ElevenLabs, then give
 * it a public label. Nothing is stored until the check passes.
 */
import {
  agentPrivacyProblem,
  agentRetentionDays,
  agentVersionInput,
  interviewerVersionInputSchema,
} from "@grasp-os/shared/interview-lab";
import type {
  AgentPrivacy,
  InterviewerVersion,
  LabResult,
} from "@grasp-os/shared/interview-lab";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@grasp-os/ui/components/accordion";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Combobox, ComboboxEmpty } from "@grasp-os/ui/components/combobox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArchiveIcon,
  AudioWaveformIcon,
  Icon,
  LockIcon,
  PlusIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId, useRef, useState } from "react";

import { PagePart } from "../admin/page-part.tsx";
import { formatDate, plural } from "../admin/words.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { requestLab } from "./manage.ts";

const styles = stylex.create({
  list: { display: "grid", gap: space["3"] },
  card: { display: "grid", gap: space["3"] },
  form: { display: "grid", gap: space["5"] },
  badges: { display: "flex", flexWrap: "wrap", gap: space["2"] },
  details: { paddingBlockStart: space["2"] },
  picker: { width: "100%" },
  start: { justifySelf: "start" },
});

/** Where Settings' readiness leads to add a version: this part of the page. */
export const versionsPart = "interviewer-versions";

/** ElevenLabs retention as verified for this version, separate from Grasp's own recording and retention. */
const privacyOf = ({
  providerRetentionDays: days,
}: Pick<InterviewerVersion, "providerRetentionDays">): string =>
  days === 0
    ? "ElevenLabs keeps no transcripts or audio"
    : `ElevenLabs keeps transcripts up to ${days} ${plural(days, "day", "days")}, without audio`;

const dateOf = (at: number) => formatDate(new Date(at).toISOString());

// Staff are named by their Access email. A version imported from the
// lab's earlier configuration names no one.
const addedWords = ({ createdAt, createdBy }: InterviewerVersion) =>
  createdBy.includes("@")
    ? `Added ${dateOf(createdAt)} by ${createdBy}`
    : `Imported ${dateOf(createdAt)} from earlier configuration`;

const ArchiveVersion = ({
  version,
  archived,
}: {
  version: InterviewerVersion;
  archived: () => void;
}) => (
  <ConfirmDialog
    trigger={
      <Button size="sm" variant="ghost" aria-label={`Archive ${version.label}`}>
        <Icon icon={ArchiveIcon} />
        Archive
      </Button>
    }
    title={`Archive ${version.label}?`}
    description="This version will stop being offered for new invitations and public sign-ups (closing public sign-ups if it’s the last active version selected). Existing links still need the saved ElevenLabs settings. Interviews and results stay intact. Version labels can’t be reused."
    confirm="Archive version"
    command={{ action: "archiveVersion", label: version.label }}
    done={archived}
  />
);

const AgentDetails = ({
  agent,
}: {
  agent: AgentPrivacy | InterviewerVersion;
}) => (
  <KeyValueList
    orientation="horizontal"
    divided
    items={[
      {
        id: "agent",
        label: "ElevenLabs agent",
        value: agent.agentId,
        mono: true,
        copyable: true,
      },
      {
        id: "prompt",
        label: "Prompt version",
        value: agent.promptVersion,
      },
      { id: "model", label: "Model", value: agent.model },
      { id: "voice", label: "Voice", value: agent.voice },
      {
        id: "settings",
        label: "Conversation settings",
        value: agent.conversationSettings,
      },
    ]}
  />
);

/** One version: its label, who added it, its state and privacy, its configuration on request. */
const VersionCard = ({
  version,
  changed,
}: {
  version: InterviewerVersion;
  changed: () => void;
}) => {
  const { archivedAt, archivedBy } = version;
  return (
    <Card asChild variant="outline" size="sm">
      <section>
        <CardHeader>
          <CardTitle>{version.label}</CardTitle>
          <CardDescription>
            {archivedAt === null
              ? addedWords(version)
              : `${addedWords(version)} · Archived ${dateOf(archivedAt)}${archivedBy === null ? "" : ` by ${archivedBy}`}`}
          </CardDescription>
          {archivedAt === null ? (
            <CardAction>
              <ArchiveVersion version={version} archived={changed} />
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent>
          <div {...stylex.props(styles.card)}>
            <div {...stylex.props(styles.badges)}>
              <Badge dot variant={archivedAt === null ? "success" : "default"}>
                {archivedAt === null ? "Active" : "Archived"}
              </Badge>
              <Badge icon={LockIcon}>{privacyOf(version)}</Badge>
            </div>
            <Collapsible variant="plain" fitContent>
              <CollapsibleTrigger>Agent details</CollapsibleTrigger>
              <CollapsibleContent>
                <div {...stylex.props(styles.details)}>
                  <AgentDetails agent={version} />
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>
        </CardContent>
      </section>
    </Card>
  );
};

type AgentPage = Extract<LabResult, { type: "agents" }>;
type Directory = Pick<AgentPage, "agents" | "nextCursor"> & {
  loading: boolean;
  error?: string;
};
type Selection =
  | { agentId: string; status: "reading" }
  | { agentId: string; status: "failed"; message: string }
  | { agentId: string; status: "ready"; agent: AgentPrivacy };

// Agent names belong to the private workspace. Suggest a separate public label.
const suggestedLabel = (taken: readonly InterviewerVersion[]) => {
  const labels = new Set(taken.map(({ label }) => label));
  let index = 1;
  while (labels.has(`Stephen v${index}`)) {
    index += 1;
  }
  return `Stephen v${index}`;
};

const verificationLine = (agent: AgentPrivacy, days: number): string => {
  if (agent.zeroRetentionMode) {
    return "ElevenLabs zero retention mode is on, so it keeps no transcripts or audio. Grasp still records and keeps both voices.";
  }
  if (days === 0) {
    return "ElevenLabs keeps no transcripts or audio (0-day retention). Grasp still records and keeps both voices.";
  }
  return `ElevenLabs keeps transcripts up to ${days} ${plural(days, "day", "days")}, without audio. Grasp still records and keeps both voices.`;
};

const AgentSummary = ({ agent }: { agent: AgentPrivacy }) => {
  const days = agentRetentionDays(agent);
  if (days === null) {
    return null;
  }
  return (
    <div {...stylex.props(styles.list)}>
      <Alert variant="success">
        <AlertTitle>ElevenLabs privacy verified</AlertTitle>
        <AlertDescription>{verificationLine(agent, days)}</AlertDescription>
      </Alert>
      <Collapsible variant="plain" fitContent>
        <CollapsibleTrigger>Agent details</CollapsibleTrigger>
        <CollapsibleContent>
          <div {...stylex.props(styles.details)}>
            <AgentDetails agent={agent} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
};

const agentOptions = (agents: Directory["agents"]) => {
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const agent of agents) {
    if (names.has(agent.name)) {
      duplicates.add(agent.name);
    }
    names.add(agent.name);
  }
  return agents.map((agent) => ({
    value: agent.agentId,
    label: duplicates.has(agent.name)
      ? `${agent.name} (${agent.agentId})`
      : agent.name,
    keywords: [agent.agentId],
  }));
};

const AgentPicker = ({
  directory,
  selection,
  busy,
  choose,
  loadMore,
}: {
  directory: Directory;
  selection: Selection | null;
  busy: boolean;
  choose: (agentId: string) => void;
  loadMore: () => void;
}) => {
  const { agents } = directory;
  const selected =
    selection !== null &&
    agents.some((agent) => agent.agentId === selection.agentId)
      ? selection.agentId
      : null;
  const empty =
    !directory.loading &&
    agents.length === 0 &&
    directory.nextCursor === undefined;
  const error =
    directory.error ??
    (empty
      ? "No eligible agents found. Create a dedicated Research agent in ElevenLabs, then try again."
      : null);
  return (
    <>
      {agents.length > 0 && (
        <Field>
          <FieldLabel>ElevenLabs agent</FieldLabel>
          <Combobox
            name="agentId"
            items={agentOptions(agents)}
            value={selected}
            disabled={busy}
            placeholder="Choose an agent"
            triggerLabel="Show ElevenLabs agents"
            style={styles.picker}
            onValueChange={(agentId) => {
              choose(agentId ?? "");
            }}
          >
            <ComboboxEmpty>
              {directory.nextCursor === undefined
                ? "No matching agents"
                : "No matching agents loaded yet. Load more agents below."}
            </ComboboxEmpty>
          </Combobox>
          {selection === null && (
            <FieldDescription>
              Grasp checks the agent’s settings before invitations and calls.
              For changes, add a new version and keep the previous revision
              available in ElevenLabs for existing links.
            </FieldDescription>
          )}
        </Field>
      )}
      {directory.loading && (
        <Text as="span" size="sm" color="muted">
          <output>Loading ElevenLabs agents…</output>
        </Text>
      )}
      {!directory.loading && agents.length === 0 && error === null && (
        <Text as="span" size="sm" color="muted">
          <output>
            No eligible agents on this page. Load more to keep looking.
          </output>
        </Text>
      )}
      {error !== null && (
        <Alert variant="destructive">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      )}
      {!directory.loading &&
        (error !== null || directory.nextCursor !== undefined) && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={loadMore}
            style={styles.start}
          >
            {error === null ? "Load more agents" : "Retry loading agents"}
          </Button>
        )}
    </>
  );
};

const AddVersion = ({
  taken,
  added,
  prominent = false,
}: {
  taken: readonly InterviewerVersion[];
  added: () => void;
  /** The page's first step: the full-size button, where nothing else is there yet. */
  prominent?: boolean;
}) => {
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [label, setLabel] = useState("");
  const [takenLabel, setTakenLabel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  // The form sits in the dialog's scrolling body; its submit button stays
  // in the footer, which never scrolls away on a phone or a short window.
  const formId = useId();

  const load = async (page?: Directory) => {
    const pending = {
      agents: page?.agents ?? [],
      nextCursor: page?.nextCursor,
      loading: true,
    };
    setDirectory(pending);
    const result = await requestLab({
      action: "listAgents",
      cursor: pending.nextCursor,
    });
    setDirectory((current) => {
      if (current !== pending) {
        return current;
      }
      if (result.type !== "agents") {
        return {
          ...pending,
          loading: false,
          error:
            result.type === "error"
              ? result.message
              : "Couldn’t load ElevenLabs agents. Try again.",
        };
      }
      const agents = new Map(
        pending.agents.map((agent) => [agent.agentId, agent])
      );
      for (const agent of result.agents) {
        agents.set(agent.agentId, agent);
      }
      return {
        agents: [...agents.values()],
        nextCursor: result.nextCursor,
        loading: false,
      };
    });
  };
  const openDialog = (open: boolean) => {
    if (saving.current) {
      return;
    }
    setSelection(null);
    if (open) {
      setLabel(suggestedLabel(taken));
      void load();
    } else {
      setDirectory(null);
    }
  };

  const inspect = async (agentId: string) => {
    if (!agentId) {
      setSelection(null);
      return;
    }
    // A previous request may complete after a new selection, even for the same ID.
    const pending: Selection = { status: "reading", agentId };
    setSelection(pending);
    const result = await requestLab({ action: "inspectAgent", agentId });
    setSelection((current) => {
      if (current !== pending) {
        return current;
      }
      if (result.type !== "agent" || result.agent.agentId !== agentId) {
        return {
          status: "failed",
          agentId,
          message:
            result.type === "error"
              ? result.message
              : "Couldn’t verify this agent. Try again.",
        };
      }
      const problem = agentPrivacyProblem(result.agent);
      return problem === null
        ? { status: "ready", agentId, agent: result.agent }
        : { status: "failed", agentId, message: problem };
    });
  };

  const name = label.trim();
  const version =
    selection?.status === "ready"
      ? agentVersionInput(name, selection.agent)
      : null;
  let labelProblem = null;
  if (takenLabel === name || taken.some((item) => item.label === name)) {
    labelProblem =
      "This label is already used or archived. Choose a different one.";
  } else if (
    version &&
    !interviewerVersionInputSchema.shape.label.safeParse(name).success
  ) {
    labelProblem = "Enter a label of up to 64 characters.";
  }
  const submit = async () => {
    if (saving.current || !version || labelProblem !== null) {
      return;
    }
    saving.current = true;
    setBusy(true);
    const result = await requestLab({
      action: "addVersion",
      version,
      ...(selection?.status === "ready" && selection.agent.zeroRetentionMode
        ? { zeroRetentionMode: true }
        : {}),
    });
    saving.current = false;
    setBusy(false);
    if (result.type === "error" && result.code === "label_taken") {
      setTakenLabel(name);
      return;
    }
    if (result.type !== "done") {
      setSelection({
        agentId: version.agentId,
        status: "failed",
        message:
          result.type === "error"
            ? result.message
            : "Couldn’t save this version. Try again.",
      });
      return;
    }
    openDialog(false);
    added();
  };

  return (
    <Dialog
      open={directory !== null}
      dismissible={!busy}
      onOpenChange={openDialog}
    >
      <DialogTrigger asChild>
        <Button size={prominent ? "default" : "sm"}>
          <Icon icon={PlusIcon} />
          Add version
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>Add interviewer version</DialogTitle>
          <DialogDescription>
            Choose an ElevenLabs agent dedicated to interviews.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            id={formId}
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
            {...stylex.props(styles.form)}
          >
            {directory && (
              <AgentPicker
                directory={directory}
                selection={selection}
                busy={busy}
                choose={(id) => {
                  void inspect(id);
                }}
                loadMore={() => {
                  void load(directory);
                }}
              />
            )}
            {selection?.status === "reading" && (
              <Text as="span" size="sm" color="muted">
                <output>Checking ElevenLabs privacy settings…</output>
              </Text>
            )}
            {selection?.status === "failed" && (
              <Alert variant="destructive">
                <AlertTitle>This agent can’t be added yet</AlertTitle>
                <AlertDescription>{selection.message}</AlertDescription>
                <AlertAction>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      void inspect(selection.agentId);
                    }}
                  >
                    Check again
                  </Button>
                </AlertAction>
              </Alert>
            )}
            {selection?.status === "ready" && (
              <>
                <AgentSummary agent={selection.agent} />
                <Field data-invalid={labelProblem !== null}>
                  <FieldLabel>Public label</FieldLabel>
                  <Input
                    name="label"
                    maxLength={64}
                    disabled={busy}
                    value={label}
                    onChange={(event) => {
                      setLabel(event.currentTarget.value);
                    }}
                  />
                  {labelProblem === null ? (
                    <FieldDescription>
                      Shown in invitations and results. Pick a unique label with
                      no private details (for example, “Stephen v1”).
                    </FieldDescription>
                  ) : (
                    <FieldError>{labelProblem}</FieldError>
                  )}
                </Field>
              </>
            )}
          </form>
        </DialogBody>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              openDialog(false);
            }}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={busy || !version || labelProblem !== null}
          >
            {busy ? "Adding…" : "Add version"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** Settings' interviewer versions: the active ones, a way to add one, then the archived ones. */
export const InterviewerVersions = ({
  versions,
  changed,
}: {
  /** Every version, archived ones included, oldest first. */
  versions: readonly InterviewerVersion[];
  /** Reads Research again after a version was added or archived. */
  changed: () => void;
}) => {
  const active = versions.filter(({ archivedAt }) => archivedAt === null);
  const archived = versions.filter(({ archivedAt }) => archivedAt !== null);
  return (
    <PagePart
      id={versionsPart}
      title="Interviewer versions"
      description="Verified ElevenLabs agents for new invitations and sign-ups. Adding or archiving takes effect immediately."
      action={
        active.length === 0 ? null : (
          <AddVersion taken={versions} added={changed} />
        )
      }
    >
      {active.length === 0 ? (
        <Empty align="start" size="sm">
          <EmptyHeader>
            <EmptyMedia icon={AudioWaveformIcon} />
            <EmptyTitle>No active interviewer version</EmptyTitle>
            <EmptyDescription>
              Add a verified ElevenLabs agent before inviting participants or
              opening public sign-ups.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <AddVersion taken={versions} added={changed} prominent />
          </EmptyContent>
        </Empty>
      ) : (
        <div {...stylex.props(styles.list)}>
          {active.map((version) => (
            <VersionCard
              key={version.label}
              version={version}
              changed={changed}
            />
          ))}
        </div>
      )}
      {archived.length === 0 ? null : (
        <Accordion>
          <AccordionItem value="archived">
            <AccordionTrigger>
              {`${archived.length} archived ${plural(archived.length, "version", "versions")}`}
            </AccordionTrigger>
            <AccordionContent>
              <div {...stylex.props(styles.list)}>
                {archived.map((version) => (
                  <VersionCard
                    key={version.label}
                    version={version}
                    changed={changed}
                  />
                ))}
              </div>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      )}
    </PagePart>
  );
};
