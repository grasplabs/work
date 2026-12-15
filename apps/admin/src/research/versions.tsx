/** Interviewer versions keep the configuration recorded when staff added them. */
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
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { ArchiveIcon, Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";

import { PagePart } from "../admin/page-part.tsx";
import { formatDate, plural } from "../admin/words.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { requestLab } from "./manage.ts";

const styles = stylex.create({
  list: { display: "grid", gap: space["3"] },
  card: { display: "grid", gap: space["3"] },
  form: { display: "grid", gap: space["5"] },
  badges: { display: "flex", flexWrap: "wrap", gap: space["1"] },
});

/** Recording and retention as stored for this version. */
const privacyOf = ({
  providerRetentionDays: days,
}: Pick<InterviewerVersion, "providerRetentionDays">): string =>
  days === 0
    ? "Provider recording off · 0-day retention setting"
    : `Provider recording off · ≤ ${days}d retention`;

const dateOf = (at: number) => formatDate(new Date(at).toISOString());

// Staff are named by their Access email. A version imported from the
// lab's earlier configuration names no one.
const addedWords = ({ createdAt, createdBy }: InterviewerVersion) =>
  createdBy.includes("@")
    ? `Added ${dateOf(createdAt)} by ${createdBy}`
    : `Imported ${dateOf(createdAt)} from the earlier configuration`;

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
    description="It can no longer be used for new invites or public sign-ups, and public sign-ups stop giving it out (closing sign-ups if it was the last enabled version). Invites already sent with it still work, and every interview and result it has stays. A label is never reused."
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
              <Badge variant="outline">{privacyOf(version)}</Badge>
            </div>
            <AgentDetails agent={version} />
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

const AgentSummary = ({ agent }: { agent: AgentPrivacy }) => {
  const days = agentRetentionDays(agent);
  if (days === null) {
    return null;
  }
  return (
    <div {...stylex.props(styles.list)}>
      <Alert variant="success">
        <AlertTitle>Privacy settings verified</AlertTitle>
        <AlertDescription>
          {agent.zeroRetentionMode
            ? "Zero retention mode is on."
            : `Voice recording is off. Retention is set to ${days} ${plural(days, "day", "days")}.`}
        </AlertDescription>
      </Alert>
      <Accordion>
        <AccordionItem value="details">
          <AccordionTrigger>Agent details</AccordionTrigger>
          <AccordionContent>
            <AgentDetails agent={agent} />
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  );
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
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const agent of agents) {
    if (names.has(agent.name)) {
      duplicates.add(agent.name);
    }
    names.add(agent.name);
  }
  const empty =
    !directory.loading &&
    agents.length === 0 &&
    directory.nextCursor === undefined;
  const error =
    directory.error ??
    (empty
      ? "No interview agents found. Create a dedicated agent in ElevenLabs, then try again."
      : null);
  return (
    <>
      {agents.length > 0 && (
        <Field>
          <FieldLabel>ElevenLabs agent</FieldLabel>
          <NativeSelect
            name="agentId"
            value={selection?.agentId ?? ""}
            disabled={busy}
            onChange={(event) => {
              choose(event.target.value);
            }}
          >
            <NativeSelectOption value="">Choose an agent</NativeSelectOption>
            {agents.map((agent) => (
              <NativeSelectOption key={agent.agentId} value={agent.agentId}>
                {duplicates.has(agent.name)
                  ? `${agent.name} (${agent.agentId})`
                  : agent.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      )}
      {directory.loading && <output>Loading ElevenLabs agents…</output>}
      {!directory.loading && agents.length === 0 && error === null && (
        <output>
          No eligible agents on this page. Load more to keep looking.
        </output>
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
            disabled={busy}
            onClick={loadMore}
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
}: {
  taken: readonly InterviewerVersion[];
  added: () => void;
}) => {
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [label, setLabel] = useState("");
  const [takenLabel, setTakenLabel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);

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
    labelProblem = "This label is already in use or archived. Choose another.";
  } else if (
    version &&
    !interviewerVersionInputSchema.shape.label.safeParse(name).success
  ) {
    labelProblem = "Enter a public label of up to 64 characters.";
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
        <Button size="sm">
          <Icon icon={PlusIcon} />
          Add version
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>Add an interviewer version</DialogTitle>
          <DialogDescription>
            Choose an ElevenLabs agent. Grasp checks its privacy settings. To
            use different settings later, add a new version.
          </DialogDescription>
        </DialogHeader>
        <form
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogBody>
            <div {...stylex.props(styles.form)}>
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
                <output>Checking privacy settings…</output>
              )}
              {selection?.status === "failed" && (
                <>
                  <Alert variant="destructive">
                    <AlertTitle>{selection.message}</AlertTitle>
                  </Alert>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      void inspect(selection.agentId);
                    }}
                  >
                    Check again
                  </Button>
                </>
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
                        Shown on invites and results. Choose a unique label
                        without private details.
                      </FieldDescription>
                    ) : (
                      <FieldError>{labelProblem}</FieldError>
                    )}
                  </Field>
                </>
              )}
            </div>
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
              disabled={busy || !version || labelProblem !== null}
            >
              {busy ? "Adding…" : "Add version"}
            </Button>
          </DialogFooter>
        </form>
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
      title="Interviewer versions"
      description="The ElevenLabs agents participants talk to. Invites and public sign-ups use only active versions."
      action={<AddVersion taken={versions} added={changed} />}
    >
      {active.length === 0 ? (
        <Alert variant="warning">
          <AlertTitle>No active interviewer version</AlertTitle>
          <AlertDescription>
            Add one before inviting participants or opening public sign-ups.
          </AlertDescription>
        </Alert>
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
