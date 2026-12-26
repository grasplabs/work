/**
 * An organization's Setup, its first two tabs: how its own Grasp stands
 * (Status) and what the admin's audit log keeps of it (History), set on
 * the page as the product sets one: its facts as a list of names and
 * values, the one thing to do (open its Grasp) at the head, its Workers
 * as a table (rows as cards on a phone), its AI in a few facts, and what
 * needs a look as rows with their action. What the admin's records say
 * is worked out here too, for the Releases and Settings tabs
 * (src/admin/setup.tsx) and the follow that reads it again. Unlike the
 * other sections it reads the admin's own records (apps/deployer/src/clients/setup.ts),
 * so it shows whether or not the company's core answers.
 */
import type { AdminSoulSignals } from "@grasp-os/shared/admin-snapshot";
import { failingJobsLine } from "@grasp-os/shared/admin/admin-account";
import type { AiStatusReport } from "@grasp-os/shared/ai-status-report";
import type { DriftCheck } from "@grasp-os/shared/deployer";
import { channelWords } from "@grasp-os/shared/deployer/channel-words";
import type {
  ClientHostingView,
  ProvisioningProgress,
  ProvisioningView,
} from "@grasp-os/shared/deployer/hosting";
import type {
  ClientSetup,
  HistoryEntry,
} from "@grasp-os/shared/deployer/organizations";
import type { ClientDriftState } from "@grasp-os/shared/deployer/rollout";
import {
  notStartedWords,
  operationErrorWords,
} from "@grasp-os/shared/deployer/stop-words";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@grasp-os/ui/components/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowUpRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { getRouteApi, Link, useRouter } from "@tanstack/react-router";
import { use, useState, Suspense } from "react";
import type { ReactNode } from "react";

import {
  asWrittenPercent,
  repliesOf,
  soulsOverBars,
  writtenOf,
} from "../clients/soul-signals.ts";
import type { SoulSignalKind } from "../clients/soul-signals.ts";
import { overBars, signalsOf } from "../clients/stephen-signals.ts";
import type { StephenSignals } from "../clients/stephen-signals.ts";
import { thenRefresh, useAction } from "../use-action.ts";
import { aiStatusLine, graspAiLine } from "./ai-status-words.ts";
import { retryProvisioningFn, retryClientFn } from "./deployer-acts.ts";
import { fetchDrift } from "./deployer-reads.ts";
import { UnreadSection } from "./failure.tsx";
import { formatTime } from "./format.ts";
import { placeRefusals } from "./hosting-refusals.ts";
import { useOrgReadNow } from "./organization.tsx";
import { attentionWords } from "./platform-parts.tsx";
import { ProvisioningProgressView, ReadySteps } from "./progress-view.tsx";
import { partValue, useSettledNow } from "./settled.tsx";
import type { Part } from "./settled.tsx";
import { LiveNumbers } from "./setup-actions.tsx";
import {
  actorWords,
  entryWords,
  errorOf,
  shownEntries,
} from "./setup-history.ts";
import { Actions, ErrorCode, Failure, Group, Quiet } from "./setup-parts.tsx";
import { useRolloutAction } from "./use-rollout-action.ts";
import { formatDate } from "./words.ts";

/** A day as the section says it: "2 Sep 2026". */
export const dayOf = (at: Date): string =>
  formatDate(at.toISOString().slice(0, 10));

/** A version's id, short. */
const shortVersion = (id: string): string => id.slice(0, 8);

const root = getRouteApi("__root__");

// The words of the admin's own records, as staff read them.

type DeployStatus = NonNullable<ClientSetup["deploy"]>["status"];

export const deployWords: Record<DeployStatus, string> = {
  deploying: "deploying",
  done: "done",
  failed: "failed",
};

const driftWords: Record<ClientDriftState, string> = {
  in_sync: "In sync: running the deployed version",
  drifted: "Drifted: running a different version than recorded",
  split: "Split: running two versions at once",
  off_pin: "Off pin: running a different release than pinned",
  unknown: "Unknown: nothing is live yet, or Cloudflare could not be read",
};

// What the admin's records say, worked out.

/** What about a company's platform needs someone at Grasp, the most pressing first. */
type PlatformNeed =
  | {
      kind: "attention";
      attention: NonNullable<ProvisioningView["needsAttention"]>;
      view: ProvisioningView;
    }
  | { kind: "provisioning"; view: ProvisioningView }
  | { kind: "not_started"; why: ProvisioningView["notStarted"] }
  | { kind: "deploy"; deploy: NonNullable<ClientSetup["deploy"]> }
  | { kind: "secrets" }
  | { kind: "settings" }
  | { kind: "teams_bot_secret"; days: number }
  | { kind: "stephen"; over: number }
  | { kind: "souls"; over: Set<SoulSignalKind> }
  | { kind: "jobs"; line: string };

/** How many days before its Teams bot's secret expires its Setup says it needs a new one. */
const botSecretWarnDays = 30;

/** How long until its Teams bot's secret expires, `days` from now, as a sentence. */
const botSecretWords = (days: number): string => {
  if (days > 1) {
    return `Teams bot client secret expires in ${days} days.`;
  }
  if (days === 1) {
    return "Teams bot client secret expires tomorrow.";
  }
  return days === 0
    ? "Teams bot client secret expires today. Stephen will stop answering in Teams once it expires."
    : "Teams bot client secret has expired. Stephen cannot answer in Teams.";
};

/** What a live company's chat apps need: a new bot secret soon. */
const chatNeedsOf = (setup: ClientSetup): PlatformNeed[] => {
  const days = setup.teamsBotSecretDays;
  return days !== null && days <= botSecretWarnDays
    ? [{ kind: "teams_bot_secret", days }]
    : [];
};

/**
 * How a live company's Stephen fares: his signals; `waiting` while its
 * core is asked; `unread` while it doesn't answer or refuses the read;
 * null for a company not live, or a core that doesn't count Stephen yet.
 */
type Stephen = StephenSignals | "waiting" | "unread" | null;

/** How a live company's Stephen fares, as its core answers its page now (`useOrgReadNow`). */
const useStephen = (setup: ClientSetup): Stephen => {
  const read = useOrgReadNow();
  if (!setup.provisioning.state.live) {
    return null;
  }
  if (read === null) {
    return "waiting";
  }
  return read.admin.state === "answered"
    ? signalsOf(read.admin.snapshot)
    : "unread";
};

/** A look at Stephen, when one of his signals is over its bar. */
const stephenNeedsOf = (stephen: Stephen): PlatformNeed[] => {
  const over =
    stephen === null || typeof stephen === "string"
      ? 0
      : overBars(stephen).size;
  return over > 0 ? [{ kind: "stephen", over }] : [];
};

/**
 * How a live company's Souls fare, once its core answered: null until
 * then, and where it doesn't count them or couldn't read them just now.
 */
const useSouls = (setup: ClientSetup): AdminSoulSignals | null => {
  const read = useOrgReadNow();
  return setup.provisioning.state.live && read?.admin.state === "answered"
    ? read.admin.snapshot.souls
    : null;
};

/** A look at its Souls, when they fail or are changed more often. */
const soulNeedsOf = (souls: AdminSoulSignals | null): PlatformNeed[] => {
  const over = souls === null ? null : soulsOverBars(souls);
  return over !== null && over.size > 0 ? [{ kind: "souls", over }] : [];
};

/**
 * A look at a live company's background jobs, once its core answered that
 * some don't do their work: each by name from the page's own read, or that
 * there are some from its summary, which a company that keeps Grasp's staff
 * out still answers.
 */
const useJobNeeds = (clientId: string, setup: ClientSetup): PlatformNeed[] => {
  const read = useOrgReadNow();
  const summaries = useSettledNow(root.useLoaderData().summaries);
  if (!setup.provisioning.state.live) {
    return [];
  }
  if (read?.admin.state === "answered") {
    const { failingJobs } = read.admin.snapshot;
    return failingJobs.length > 0
      ? [{ kind: "jobs", line: failingJobsLine(failingJobs) }]
      : [];
  }
  const entry = summaries?.find(({ client }) => client.id === clientId);
  return entry?.state === "answered" &&
    entry.summary.needs.some(({ kind }) => kind === "jobs")
    ? [
        {
          kind: "jobs",
          line: "Background jobs aren’t doing their work. The organization’s logs say which and why.",
        },
      ]
    : [];
};

/** Whether its secrets rotated and no deploy has made them live since. */
export const secretsWaiting = (account: ClientSetup["account"]): boolean =>
  account?.rotatedAt !== null &&
  account?.rotatedAt !== undefined &&
  (account.rotationLiveAt === null ||
    account.rotationLiveAt < account.rotatedAt);

/**
 * Whether its last deploy failed and waits for staff: failed or set aside
 * where the pass leaves it to them (its row's state, `standingOf`), never
 * one the pass deploys again by itself. One the pass doesn't read (not
 * placed: no row) is never deployed again by it, so its failure on the
 * release it should run waits for staff.
 */
const deployNeedsStaff = ({ standing, deploy, target }: ClientSetup): boolean =>
  deploy !== null &&
  (standing === null
    ? deploy.status === "failed" && deploy.releaseId === target
    : standing.state === "failed" || standing.state === "set_aside");

export const needsOf = (setup: ClientSetup): PlatformNeed[] => {
  const { provisioning, deploy } = setup;
  const needs: PlatformNeed[] = [];
  if (provisioning.phase === "failed") {
    needs.push(
      provisioning.needsAttention === null
        ? { kind: "provisioning", view: provisioning }
        : {
            kind: "attention",
            attention: provisioning.needsAttention,
            view: provisioning,
          }
    );
  }
  if (provisioning.phase === "placing") {
    needs.push({ kind: "not_started", why: provisioning.notStarted });
  }
  const active = provisioning.state.live;
  // A rollout's deploy is a live client's.
  if (active && deploy !== null && deployNeedsStaff(setup)) {
    needs.push({ kind: "deploy", deploy });
  }
  if (active && secretsWaiting(setup.account)) {
    needs.push({ kind: "secrets" });
  }
  if (active && setup.configPending) {
    needs.push({ kind: "settings" });
  }
  return active ? [...needs, ...chatNeedsOf(setup)] : needs;
};

/** What a stop's code means, in a sentence (`stopWordsOf`). */
type StopWords = (code: string) => string;

/**
 * What a stop's code means, as its steps' notice says it (`progress`)
 * when they stopped with that code: the notice keeps the stop's own words,
 * which name the database, bucket or service that didn't answer
 * (stop-words.ts `operationErrorWords`), and the code alone can't. The
 * code's own words otherwise, its steps unread too.
 */
const stopWordsOf =
  (progress: ProvisioningProgress | null | undefined): StopWords =>
  (code) =>
    progress?.code === code &&
    progress.notice !== null &&
    progress.notice !== ""
      ? progress.notice
      : operationErrorWords(code);

/** A need in a sentence. */
const needWords = (need: PlatformNeed, stopWords: StopWords): ReactNode => {
  if (need.kind === "attention") {
    const { attention, view } = need;
    const code = attention.code ?? view.stopped?.error ?? null;
    return (
      <>
        {attentionWords[attention.reason]}
        {code === null ? null : (
          <>
            {" "}
            <ErrorCode code={code} />
            {` ${stopWords(code)}`}
          </>
        )}
      </>
    );
  }
  if (need.kind === "provisioning") {
    const { view } = need;
    const label = view.state.setup === "returning" ? "Restore" : "Setup";
    return view.stopped === null ? (
      `${label} stopped. Grasp is retrying automatically.`
    ) : (
      <>
        {`${label} stopped after the ${view.stopped.step} step. Grasp is retrying automatically: `}
        <ErrorCode code={view.stopped.error} />
        {` ${stopWords(view.stopped.error)}`}
      </>
    );
  }
  if (need.kind === "not_started") {
    return notStartedWords(need.why);
  }
  if (need.kind === "deploy") {
    const { deploy } = need;
    const what = `Deploy of ${deploy.releaseId} failed`;
    return deploy.error === null ? (
      `${what}. Retry once the underlying issue is fixed.`
    ) : (
      <>
        {`${what}: `}
        <ErrorCode code={deploy.error} />
        {` ${stopWords(deploy.error)} Retry once the underlying issue is fixed.`}
      </>
    );
  }
  if (need.kind === "secrets") {
    return "Rotated secrets are waiting for the next deploy to take effect.";
  }
  if (need.kind === "settings") {
    return "Saved settings are waiting for the next deploy to take effect.";
  }
  if (need.kind === "teams_bot_secret") {
    return `${botSecretWords(need.days)} Create a new client secret in this organization's Entra tenant, then save it and its expiry date under Teams bot in Settings.`;
  }
  if (need.kind === "jobs") {
    return need.line;
  }
  if (need.kind === "souls") {
    return [
      need.over.has("souls_failing") && "Souls often cannot write a draft.",
      need.over.has("souls_worse") &&
        "Souls' replies are used as written much less often than before.",
      "See Souls below.",
    ]
      .filter(Boolean)
      .join(" ");
  }
  return `${need.over === 1 ? "One Stephen health signal is" : `${need.over} Stephen health signals are`} above threshold. See Stephen below.`;
};

/** How a company's platform stands, as one word. */
type Standing =
  | "retrying"
  | "setup"
  | "returning"
  | "healthy"
  | "attention"
  | "offboarded";

const retryingAutomatically = (needs: PlatformNeed[]): boolean =>
  needs.length === 1 && needs[0]?.kind === "provisioning";

const standingOf = (setup: ClientSetup, needs: PlatformNeed[]): Standing => {
  if (setup.provisioning.client?.status === "offboarded") {
    return "offboarded";
  }
  if (retryingAutomatically(needs)) {
    return "retrying";
  }
  if (needs.length > 0) {
    return "attention";
  }
  if (setup.provisioning.state.live) {
    return "healthy";
  }
  // Live before, it's set up again: being taken back, not brand new.
  return setup.provisioning.state.setup === "returning" ? "returning" : "setup";
};

const standingWords: Record<Standing, string> = {
  retrying: "Retrying automatically",
  setup: "Provisioning",
  returning: "Restoring",
  healthy: "Healthy",
  attention: "Needs attention",
  offboarded: "Offboarded",
};

/**
 * The release its core runs: the one its people meet. None while it's
 * taken back: what's on record is stopped, until its release is up again.
 */
export const releaseOf = (setup: ClientSetup): string | null =>
  setup.provisioning.state.setup === "returning"
    ? null
    : (setup.workers.find(({ worker }) => worker === "core")?.releaseId ??
      null);

/**
 * Retry now: resumes its provisioning as the staff member
 * (`retryProvisioningFn`), which starts a new episode of automatic
 * retries and clears what needed attention.
 */
const RetryNow = ({ clientId }: { clientId: string }) => {
  const router = useRouter();
  const { busy, failure, run } = useAction(placeRefusals);
  const retry = () => {
    void run(
      async () =>
        await thenRefresh(
          async () => await retryProvisioningFn({ data: { clientId } }),
          async () => {
            await router.invalidate({ sync: true });
          }
        )
    );
  };
  return (
    <Actions>
      <Button disabled={busy} onClick={retry} size="sm" variant="outline">
        Retry now
      </Button>
      <Failure failure={failure} />
    </Actions>
  );
};

/**
 * Retry its deploy: clears its failed deploy as the staff member
 * (`retryClientFn`), so the reconciler deploys it again, pinned or not.
 */
const RetryDeploy = ({ clientId }: { clientId: string }) => {
  const router = useRouter();
  const { busy, failure, run } = useRolloutAction();
  const retry = () => {
    void run(
      async () =>
        await thenRefresh(
          async () => await retryClientFn({ data: { clientId } }),
          async () => {
            await router.invalidate({ sync: true });
          }
        )
    );
  };
  return (
    <Actions>
      <Button disabled={busy} onClick={retry} size="sm" variant="outline">
        Retry
      </Button>
      <Failure failure={failure} />
    </Actions>
  );
};

/**
 * A move to a part further down this tab, for a need seen to there: the
 * part scrolled to and its heading focused, so the keyboard carries on
 * from it. A button, not a link: the address stays the tab's own.
 */
const JumpTo = ({ id, children }: { id: string; children: ReactNode }) => (
  <Button
    onClick={() => {
      const heading = document.querySelector<HTMLElement>(`#${id}`);
      if (heading === null) {
        return;
      }
      const still = window.matchMedia(
        "(prefers-reduced-motion: reduce)"
      ).matches;
      heading.scrollIntoView({
        behavior: still ? "auto" : "smooth",
        block: "start",
      });
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }}
    size="sm"
    variant="ghost"
  >
    {children}
  </Button>
);

/**
 * Where what a need says is seen to: Platform, the tab it is done on, or
 * the part below where its steps, Stephen's or its Souls' numbers are (`stepsShown`:
 * while its steps show on the tab).
 */
const NeedAction = ({
  clientId,
  need,
  stepsShown,
}: {
  clientId: string;
  need: PlatformNeed;
  stepsShown: boolean;
}) => {
  switch (need.kind) {
    case "deploy": {
      return <RetryDeploy clientId={clientId} />;
    }
    case "secrets":
    case "settings":
    case "teams_bot_secret": {
      return (
        <Button asChild size="sm" variant="outline">
          <Link
            params={{ clientId }}
            search={{ tab: "settings" }}
            to="/organizations/$clientId/setup"
          >
            Open settings
          </Link>
        </Button>
      );
    }
    case "attention": {
      return <RetryNow clientId={clientId} />;
    }
    case "provisioning":
    case "not_started": {
      // Setting it up is seen to below, on this tab, while its steps show.
      return stepsShown ? <JumpTo id="progress">View steps</JumpTo> : null;
    }
    case "stephen": {
      return <JumpTo id="stephen">View Stephen</JumpTo>;
    }
    case "souls": {
      return <JumpTo id="souls">View Souls</JumpTo>;
    }
    case "jobs": {
      // Its logs say why: there is nothing on the admin's side to press.
      return null;
    }
    default: {
      return need satisfies never;
    }
  }
};

/**
 * What staff do about its operation once it stopped, beside why: Retry its
 * failed deploy, or resume its setting up; nothing while neither is
 * theirs to do (a deploy the reconciler starts again by itself).
 */
const StoppedAction = ({
  clientId,
  needs,
  setup,
}: {
  clientId: string;
  needs: PlatformNeed[];
  setup: ClientSetup;
}) => {
  if (needs.some(({ kind }) => kind === "deploy")) {
    return <RetryDeploy clientId={clientId} />;
  }
  return setup.provisioning.state.setup === null ? null : (
    <RetryNow clientId={clientId} />
  );
};

/** How long a company's progress stays on its Setup once it is ready. */
const readyShownMs = 24 * 60 * 60 * 1000;

/** Whether its setting up shows: while it goes or waits, and for a day once ready. */
const showsProgress = (progress: ProvisioningProgress): boolean =>
  progress.readyAt === null ||
  Date.now() - progress.readyAt.getTime() < readyShownMs;

/** Whether a company is in a hosting destination, or being provisioned in one. */
export const placedOf = (hosting: ClientHostingView | null): boolean =>
  hosting !== null &&
  (hosting.placement !== null || hosting.operation !== null);

/** Milliseconds as seconds, to one decimal. */
const secondsOf = (ms: number | null): string =>
  ms === null ? "No responses timed" : `up to ${(ms / 1000).toFixed(1)} s`;

/** Whether it runs the shared secrets in Secrets Store now, in words. */
const sharedSecretsWords = (current: boolean | null): string => {
  if (current === null) {
    return "Shared secret status is unknown. Secrets Store or Cloudflare could not be read, or nothing is live yet.";
  }
  return current
    ? "Running the current shared secrets from Secrets Store."
    : "Not running the latest shared secrets from Secrets Store. The next automatic deploy will update them.";
};

/** What its account's live read depends on: the versions the admin made live, and its last deploy's standing. */
const liveKeyOf = (setup: ClientSetup): string =>
  [
    ...setup.workers.map(({ worker, versionId }) => `${worker}:${versionId}`),
    setup.deploy?.status ?? "none",
  ].join(" ");
// ---- The page's parts -----------------------------------------------------

const STACKED = "@media (width < 48rem)";
const WIDE = "@media (width >= 64rem)";

const styles = stylex.create({
  parts: { display: "flex", flexDirection: "column", gap: space["10"] },
  // Its facts beside its AI once there is room for both.
  facts: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [WIDE]: "minmax(0, 3fr) minmax(0, 2fr)",
    },
    columnGap: space["12"],
    rowGap: space["10"],
    alignItems: "start",
  },
  table: { display: { default: "block", [STACKED]: "none" } },
  cards: { display: { default: "none", [STACKED]: "block" } },
  mono: {
    fontFamily: font.mono,
    fontSize: font.textSm,
    fontVariantNumeric: "tabular-nums",
  },
  quiet: { color: colors.mutedForeground },
  // A limit reached: its mark, then what that means, wrapping under it.
  reached: {
    display: "inline-flex",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: space["2"],
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
  },
});

const standingTones: Readonly<Record<Standing, BadgeVariant>> = {
  retrying: "warning",
  setup: "default",
  returning: "default",
  healthy: "success",
  attention: "warning",
  offboarded: "default",
};

/** Its last deploy, in a few words: its release, how it ended, and when it started. */
const lastDeployWords = (deploy: ClientSetup["deploy"]): ReactNode => {
  if (deploy === null) {
    return "None yet";
  }
  const how = `${deploy.releaseId} · ${deployWords[deploy.status]} · ${dayOf(deploy.startedAt)}`;
  return deploy.status === "failed" ? (
    <Badge variant="destructive">{how}</Badge>
  ) : (
    how
  );
};

/** Whether it is set up, in a few words: done (when), going (its steps below), or not started. */
const setUpFact = (
  state: ProvisioningView["state"],
  progress: ProvisioningProgress | null
): KeyValueItem => {
  if (progress?.state === "ready" && progress.readyAt !== null) {
    return {
      id: "setup",
      label: "Provisioning",
      value: `Every step done, ${dayOf(progress.readyAt)}`,
    };
  }
  let value = "Every step done";
  if (progress !== null) {
    value = "In progress (see steps below)";
  } else if (state.setup !== null) {
    value = "Not started";
  }
  return { id: "setup", label: "Provisioning", value };
};

/**
 * Its address, health, release and channel, last deploy and setting up,
 * as facts: its health as `standing`, or `waiting` while that waits on its
 * core's answer.
 */
const statusFacts = (
  clientId: string,
  setup: ClientSetup,
  standing: Standing | "waiting",
  progress: ProvisioningProgress | null | undefined
): KeyValueItem[] => {
  const { provisioning, deploy } = setup;
  const { client } = provisioning;
  const runs = releaseOf(setup);
  const pinned = client?.pinnedReleaseId ?? null;
  let release = runs ?? "Nothing live yet";
  if (client !== null) {
    release =
      runs === null
        ? `Nothing live yet, on ${channelWords[client.channel]}`
        : `${runs} on ${channelWords[client.channel]}${pinned === null ? "" : ", pinned"}`;
  }
  // Being taken back, what ran before is stopped and its setting up
  // is below: no release, deploy or setting up to state of it here.
  const returning = provisioning.state.setup === "returning";
  return [
    standing === "waiting"
      ? { id: "health", label: "Health", value: "", loading: true }
      : {
          id: "health",
          label: "Health",
          value: (
            <Badge dot variant={standingTones[standing]}>
              {standingWords[standing]}
            </Badge>
          ),
        },
    {
      id: "address",
      label: "Address",
      value: provisioning.hostname ?? clientId,
      mono: true,
      copyable: provisioning.hostname ?? undefined,
    },
    ...(returning
      ? []
      : [
          { id: "release", label: "Release", value: release },
          {
            id: "deploy",
            label: "Last deploy",
            value: lastDeployWords(deploy),
          },
          // Left out while its steps couldn't be read: their part says so.
          ...(progress === undefined
            ? []
            : [setUpFact(provisioning.state, progress)]),
        ]),
  ];
};

/** Its AI as facts, once its core reported it: its own provider, and Grasp's AI against its limit. */
const AiFacts = ({ status }: { status: Promise<AiStatusReport | null> }) => {
  const report = use(status);
  const grasp = graspAiLine(report);
  const items: KeyValueItem[] = [
    {
      id: "provider",
      label: "Organization provider",
      value: aiStatusLine(report),
    },
  ];
  if (grasp !== null) {
    items.push({
      id: "grasp",
      label: "AI budget used (USD)",
      value:
        report?.graspAi?.reached === true ? (
          <span {...stylex.props(styles.reached)}>
            <Badge variant="destructive">Limit reached</Badge>
            {grasp}
          </span>
        ) : (
          grasp
        ),
    });
  }
  return <KeyValueList divided items={items} orientation="horizontal" />;
};

/**
 * Its AI, read only, as its core reports it from real calls: which
 * provider its organization connected and whether it answers, and Grasp's
 * own AI against its limit. Its admins connect a provider in their own
 * Settings.
 */
const AiPart = ({ status }: { status: Promise<AiStatusReport | null> }) => (
  <Group
    description="Organization admins connect an AI provider in their own Settings."
    id="ai"
    title="AI"
  >
    <Suspense
      fallback={
        <KeyValueList
          divided
          items={[
            {
              id: "provider",
              label: "Organization provider",
              value: "",
              loading: true,
            },
            {
              id: "grasp",
              label: "AI budget used (USD)",
              value: "",
              loading: true,
            },
          ]}
          orientation="horizontal"
        />
      }
    >
      <AiFacts status={status} />
    </Suspense>
  </Group>
);

/** How many things need a look, as the part's line says it. */
const needsCountWords = (count: number): string =>
  count === 1
    ? "1 item needs attention."
    : `${count} items need attention, most urgent first.`;

/**
 * What needs someone at Grasp, at the head of the tab, each a row with
 * what to do about it: a look at its Stephen and its Souls added last, as its core
 * answers, so no row shown moves. A stop says what it means as its steps
 * do (`stopWords`).
 */
const NeedsPart = ({
  clientId,
  needs,
  stopWords,
  stepsShown,
}: {
  clientId: string;
  needs: PlatformNeed[];
  stopWords: StopWords;
  stepsShown: boolean;
}) =>
  needs.length === 0 ? null : (
    <Group
      description={
        retryingAutomatically(needs)
          ? "No manual action required."
          : needsCountWords(needs.length)
      }
      id="needs"
      title={
        retryingAutomatically(needs) ? "Automatic recovery" : "Needs attention"
      }
    >
      <ItemGroup aria-labelledby="needs" separated>
        {needs.map((need) => (
          <Item key={need.kind}>
            <ItemContent>
              <ItemTitle>{needWords(need, stopWords)}</ItemTitle>
            </ItemContent>
            <ItemActions>
              <NeedAction
                clientId={clientId}
                need={need}
                stepsShown={stepsShown}
              />
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    </Group>
  );

/** How its Stephen fares, while its core is asked. */
const StephenLoading = () => (
  <Group id="stephen" title="Stephen">
    <KeyValueList
      divided
      items={[{ id: "answered", label: "Answered", value: "", loading: true }]}
      orientation="horizontal"
    />
  </Group>
);

/**
 * How its Stephen fares in the chat apps, as its core answers its page
 * now: a fact a signal, the ones over their bar marked; waiting while its
 * core is asked; that they can't be read while it doesn't answer or
 * refuses.
 */
const StephenPart = ({ signals }: { signals: Stephen }) => {
  if (signals === null) {
    return null;
  }
  if (signals === "waiting") {
    return <StephenLoading />;
  }
  if (signals === "unread") {
    return (
      <Group id="stephen" title="Stephen">
        <Quiet>Stephen metrics cannot be read right now.</Quiet>
      </Group>
    );
  }
  const over = overBars(signals);
  const marked = (value: string, signal: Parameters<typeof over.has>[0]) =>
    over.has(signal) ? <Badge variant="warning">{value}</Badge> : value;
  return (
    <Group
      description={`Over the last ${signals.hours} hours.`}
      id="stephen"
      title="Stephen"
    >
      <KeyValueList
        divided
        items={[
          {
            id: "answered",
            label: "Answered",
            value: String(signals.answered),
          },
          {
            id: "time",
            label: "Answer time",
            value: marked(
              `Median ${secondsOf(signals.p50Ms)}, 90th percentile ${secondsOf(signals.p90Ms)}`,
              "stephen_slow"
            ),
          },
          {
            id: "failed",
            label: "Failed turns",
            value: marked(String(signals.failed), "stephen_failing"),
          },
          {
            id: "busy",
            label: "Busy",
            value: marked(String(signals.busy), "stephen_busy"),
          },
          {
            id: "refused",
            label: "Refused requests",
            value: marked(String(signals.refused), "stephen_refused"),
          },
          {
            id: "sends",
            label: "Failed sends",
            value: marked(String(signals.sendFailed), "stephen_sends_failing"),
          },
          {
            id: "uninstalled",
            label: "Uninstalled",
            value: marked(String(signals.uninstalled), "stephen_uninstalled"),
          },
          {
            id: "again",
            label: "Connections needing sign-in",
            value: marked(
              `${signals.companyAgain} organization, ${signals.personalAgain} personal`,
              "stephen_connections_again"
            ),
          },
        ]}
        orientation="horizontal"
      />
    </Group>
  );
};

/** How many of `drafts` were used as they were written. */
const asWrittenWords = (drafts: AdminSoulSignals["lately"]): string => {
  const percent = asWrittenPercent(drafts);
  return percent === null
    ? "None yet"
    : `${drafts.asWritten} of ${repliesOf(drafts)} (${percent}%)`;
};

/**
 * How its Souls fare, once its core answered: what people did with their
 * drafts, beside the weeks before, the ones over their bar marked. Nothing
 * where no Soul did anything in all that time.
 */
const SoulsPart = ({ signals }: { signals: AdminSoulSignals | null }) => {
  if (signals === null) {
    return null;
  }
  const { lately, before, waiting, unwritten, days, daysBefore } = signals;
  if (writtenOf(lately) + writtenOf(before) + waiting + unwritten === 0) {
    return null;
  }
  const over = soulsOverBars(signals);
  const marked = (value: string, signal: SoulSignalKind) =>
    over.has(signal) ? <Badge variant="warning">{value}</Badge> : value;
  return (
    <Group description={`Over the last ${days} days.`} id="souls" title="Souls">
      <KeyValueList
        divided
        items={[
          {
            id: "as-written",
            label: "Used as written",
            value: marked(asWrittenWords(lately), "souls_worse"),
          },
          {
            id: "before",
            label: `As written, ${daysBefore} days before`,
            value: asWrittenWords(before),
          },
          {
            id: "changed",
            label: "Changed first",
            value: String(lately.changed),
          },
          { id: "unused", label: "Not used", value: String(lately.unused) },
          {
            id: "waiting",
            label: "Waiting for a check",
            value: String(waiting),
          },
          // Its owner left, or what tells it was erased.
          ...(lately.unknown > 0
            ? [
                {
                  id: "unknown",
                  label: "Can't tell any more",
                  value: String(lately.unknown),
                },
              ]
            : []),
          {
            id: "unwritten",
            label: "Never written",
            value: marked(String(unwritten), "souls_failing"),
          },
        ]}
        orientation="horizontal"
      />
    </Group>
  );
};

/** What runs in its account, read from Cloudflare when staff ask. */
const WhatRuns = ({ clientId }: { clientId: string }) => {
  const [drift, setDrift] = useState<DriftCheck | null | "failed">(null);
  const [reading, setReading] = useState(false);
  const read = async () => {
    setReading(true);
    try {
      setDrift(await fetchDrift({ data: { clientId } }));
    } catch {
      setDrift("failed");
    }
    setReading(false);
  };
  let said: ReactNode =
    "Check which Worker versions Cloudflare is currently serving.";
  if (drift === "failed") {
    said = "Could not read the Cloudflare account. Try again in a moment.";
  } else if (drift !== null) {
    said =
      drift.state === "in_sync" || drift.state === "unknown" ? (
        driftWords[drift.state]
      ) : (
        <Badge variant="warning">{driftWords[drift.state]}</Badge>
      );
  }
  return (
    <>
      <div {...stylex.props(styles.row)}>
        <Text as="span" color="muted" size="sm">
          {said}
        </Text>
        <Button
          disabled={reading}
          onClick={() => {
            void read();
          }}
          size="sm"
          variant="outline"
        >
          {drift === null ? "Check live versions" : "Check again"}
        </Button>
      </div>
      {drift !== null && drift !== "failed" ? (
        <>
          <Text color="muted" size="sm">
            {sharedSecretsWords(drift.sharedSecretsCurrent)}
          </Text>
          <Table aria-label="Live Worker versions in Cloudflare">
            <TableHeader>
              <TableRow>
                <TableHead>Worker</TableHead>
                <TableHead>Deployed</TableHead>
                <TableHead>Running</TableHead>
                <TableHead hideBelow="md">State</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {drift.workers.map((worker) => (
                <TableRow key={worker.worker}>
                  <TableCell rowHeader>{worker.scriptName}</TableCell>
                  <TableCell>
                    <span {...stylex.props(styles.mono)}>
                      {worker.recorded === null
                        ? "–"
                        : shortVersion(worker.recorded)}
                    </span>
                  </TableCell>
                  <TableCell wrap>
                    <span {...stylex.props(styles.mono)}>
                      {worker.live === null
                        ? "unknown"
                        : worker.live
                            .map(
                              ({ version_id: version, percentage }) =>
                                `${shortVersion(version)} at ${percentage}%`
                            )
                            .join(", ")}
                    </span>
                  </TableCell>
                  <TableCell hideBelow="md" wrap>
                    {driftWords[worker.state]}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      ) : null}
    </>
  );
};

/** A Worker's name as the section says it: "Core". */
const workerName = (worker: string): string =>
  `${worker.slice(0, 1).toUpperCase()}${worker.slice(1)}`;

/**
 * What runs in its account: each Worker as the admin made it live (a
 * table, a card a Worker on a phone), what Cloudflare says runs when staff
 * ask, and what its deploys keep there. Nothing before anything is live.
 */
const WorkersPart = ({
  clientId,
  setup,
}: {
  clientId: string;
  setup: ClientSetup;
}) => {
  const { workers, resources } = setup;
  // Being taken back, the Workers on record are stopped: none is live.
  if (workers.length === 0 || setup.provisioning.state.setup === "returning") {
    return null;
  }
  const kept: KeyValueItem[] =
    resources === null
      ? []
      : [
          ...resources.databases.map((name) => ({
            id: `db-${name}`,
            label: "Database",
            value: name,
            mono: true,
          })),
          ...resources.buckets.map((name) => ({
            id: `files-${name}`,
            label: "Files",
            value: name,
            mono: true,
          })),
        ];
  return (
    <>
      <Group id="workers" title="Workers">
        <div {...stylex.props(styles.table)}>
          <Table aria-label="Workers">
            <TableHeader>
              <TableRow>
                <TableHead>Worker</TableHead>
                <TableHead>Release</TableHead>
                <TableHead>Version</TableHead>
                <TableHead align="end">Deployed</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {workers.map((worker) => (
                <TableRow key={worker.worker}>
                  <TableCell rowHeader>
                    {workerName(worker.worker)}{" "}
                    <span {...stylex.props(styles.quiet)}>
                      {worker.scriptName}
                    </span>
                  </TableCell>
                  <TableCell>{worker.releaseId ?? "–"}</TableCell>
                  <TableCell>
                    <span {...stylex.props(styles.mono)}>
                      {worker.versionId === null
                        ? "–"
                        : shortVersion(worker.versionId)}
                    </span>
                  </TableCell>
                  <TableCell align="end">
                    {worker.deployedAt === null
                      ? "–"
                      : dayOf(worker.deployedAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <div {...stylex.props(styles.cards)}>
          <ItemGroup aria-labelledby="workers" separated>
            {workers.map((worker) => (
              <Item key={worker.worker}>
                <ItemContent>
                  <ItemTitle>{workerName(worker.worker)}</ItemTitle>
                  <ItemDescription>
                    {[
                      worker.releaseId ?? "Nothing live",
                      worker.versionId === null
                        ? null
                        : shortVersion(worker.versionId),
                      worker.deployedAt === null
                        ? null
                        : `deployed ${dayOf(worker.deployedAt)}`,
                    ]
                      .filter((part) => part !== null)
                      .join(" · ")}
                  </ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        </div>
        <WhatRuns clientId={clientId} />
      </Group>
      {kept.length === 0 ? null : (
        <Group
          description="Databases and file buckets provisioned for this deployment."
          id="kept"
          title="Provisioned resources"
        >
          <KeyValueList divided items={kept} orientation="horizontal" />
        </Group>
      )}
    </>
  );
};

/** The way into its own Grasp, and to its audit trail there, in new tabs: the page's one primary action. */
const IntoItsGrasp = ({ hostname }: { hostname: string }) => (
  <>
    <Button asChild size="sm" variant="ghost">
      <a
        aria-label="Organization audit log, opens in a new tab"
        href={`https://${hostname}/settings/audit`}
        rel="noopener noreferrer"
        target="_blank"
      >
        Audit log
      </a>
    </Button>
    <Button asChild size="sm">
      <a
        aria-label="Open Grasp in a new tab"
        href={`https://${hostname}`}
        rel="noopener noreferrer"
        target="_blank"
      >
        Open Grasp
        <Icon icon={ArrowUpRightIcon} />
      </a>
    </Button>
  </>
);

/**
 * How its own Grasp stands: what needs a look first, each with what to do
 * about it; then the way into it, its facts beside its AI, its setting up
 * while that goes, its account when something there is off, Stephen, its
 * Souls, and its Workers.
 */
export const Status = ({
  clientId,
  setup,
  needs,
  aiStatus,
  progress,
}: {
  clientId: string;
  setup: ClientSetup;
  needs: PlatformNeed[];
  /** Its AI as its core reports it, read live and not awaited; null when unknown. */
  aiStatus: Promise<AiStatusReport | null>;
  /** Its setting up, line by line; null when there's no such client. */
  progress: Part<ProvisioningProgress | null>;
}) => {
  const { provisioning } = setup;
  const active = provisioning.state.live;
  const { hostname } = provisioning;
  const lines = partValue(progress);
  const shown = lines !== undefined && lines !== null && showsProgress(lines);
  const going = shown && lines.state !== "ready";
  const stephen = useStephen(setup);
  const souls = useSouls(setup);
  const jobNeeds = useJobNeeds(clientId, setup);
  const shownNeeds = [
    ...needs,
    ...jobNeeds,
    ...stephenNeedsOf(stephen),
    ...soulNeedsOf(souls),
  ];
  // Healthy by what the admin knows waits for how its background jobs, its
  // Stephen and its Souls fare, which one read of its core says, and which
  // may still say it needs a look: never green, then amber. While his
  // numbers can't be read, as the admin knows it: his part says so.
  const known = standingOf(setup, shownNeeds);
  const health =
    known === "healthy" && stephen === "waiting" ? "waiting" : known;
  return (
    <div {...stylex.props(styles.parts)}>
      <NeedsPart
        clientId={clientId}
        needs={shownNeeds}
        stepsShown={going}
        stopWords={stopWordsOf(lines)}
      />
      <div {...stylex.props(active && styles.facts)}>
        <Group
          actions={
            hostname === null || !active ? null : (
              <IntoItsGrasp hostname={hostname} />
            )
          }
          id="stands"
          title="Deployment status"
        >
          <KeyValueList
            divided
            items={statusFacts(clientId, setup, health, lines)}
            orientation="horizontal"
          />
          {/* For a day once every step is done, its steps and who is invited, folded. */}
          {shown && !going ? (
            <Collapsible fitContent>
              <CollapsibleTrigger>Provisioning steps</CollapsibleTrigger>
              <CollapsibleContent asChild>
                <div>
                  <ReadySteps progress={lines} />
                </div>
              </CollapsibleContent>
            </Collapsible>
          ) : null}
        </Group>
        {active ? <AiPart status={aiStatus} /> : null}
      </div>
      {going ? (
        <ProvisioningProgressView progress={lines}>
          <StoppedAction clientId={clientId} needs={needs} setup={setup} />
        </ProvisioningProgressView>
      ) : null}
      {lines === undefined ? (
        <UnreadSection id="steps" title="Provisioning steps" />
      ) : null}
      {active ? (
        // Read again once what it runs changed: a deploy that ended.
        <LiveNumbers clientId={clientId} key={liveKeyOf(setup)} />
      ) : null}
      <StephenPart signals={stephen} />
      <SoulsPart signals={souls} />
      <WorkersPart clientId={clientId} setup={setup} />
    </div>
  );
};

// ---- History ----------------------------------------------------------------

/** What an entry happened in, and its error's code when it records one. */
const EntryWhat = ({ entry }: { entry: HistoryEntry }) => {
  const error = errorOf(entry.detail);
  return (
    <>
      {entryWords(entry)}
      {error === null ? null : (
        <>
          {" "}
          <ErrorCode code={error} />
        </>
      )}
    </>
  );
};

/**
 * Everything the admin's audit log keeps of it, the newest first: a table
 * of when, what and who, and on a phone a row each with who and when under
 * what happened.
 */
export const History = ({ setup }: { setup: ClientSetup }) => {
  const entries = shownEntries(setup.history);
  if (entries.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyDescription>No history recorded yet.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <Group
      description="Newest first. Times in UTC."
      id="history"
      title="History"
    >
      <div {...stylex.props(styles.table)}>
        <Table aria-label="History">
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>What</TableHead>
              <TableHead>Who</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((entry) => (
              <TableRow key={entry.id}>
                <TableCell>{formatTime(entry.at)}</TableCell>
                <TableCell rowHeader wrap>
                  <EntryWhat entry={entry} />
                </TableCell>
                <TableCell>{actorWords(entry.actor)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div {...stylex.props(styles.cards)}>
        <ItemGroup aria-labelledby="history" separated>
          {entries.map((entry) => (
            <Item key={entry.id} size="sm">
              <ItemContent>
                <ItemTitle>
                  <EntryWhat entry={entry} />
                </ItemTitle>
                <ItemDescription>
                  {`${actorWords(entry.actor)} · ${formatTime(entry.at)}`}
                </ItemDescription>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </div>
    </Group>
  );
};
