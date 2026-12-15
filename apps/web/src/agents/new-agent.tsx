import type { Agent } from "@grasp-os/shared/agents";
import { companyToolClasses } from "@grasp-os/shared/connect";
import type { CompanyToolClass } from "@grasp-os/shared/connect";
import {
  instructionFileErrors,
  instructionsMaxLength,
  instructionsTooLong,
} from "@grasp-os/shared/instruction-files";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Navigate, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { Session } from "../core.ts";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { useAnswered } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { pageTransitionAs } from "../navigation.ts";
import { appAudienceOf } from "../settings/stephen-audience.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { briefOf, instructionsOf } from "./agent-brief.ts";
import { agentTemplates } from "./agent-templates.ts";
import { cronOf } from "./agent-wakes.tsx";
import { announceArrival } from "./arrivals.ts";
import { haloConnectorLimit } from "./new-agent-connectors.ts";
import type { SetupConnector } from "./new-agent-connectors.ts";
import { StageCorner, StageScene, StageStatus } from "./new-agent-stage.tsx";
import type { SetupStep } from "./new-agent-stage.tsx";
import {
  MeetStep,
  ShapeStep,
  ToolsStep,
  useScheduleNames,
  WorkStep,
} from "./new-agent-steps.tsx";
import type { Draft } from "./new-agent-steps.tsx";
import { newAgentStyles } from "./new-agent-styles.ts";
import type { OrbState } from "./orb/engine.ts";
import { faceOf, paletteFrom } from "./orb/palette.ts";
import { makeSetupAgent } from "./setup-agent.ts";
import { stageBeats, useStageBeats } from "./stage-beats.ts";
import type { Beats } from "./stage-beats.ts";
import {
  forgetUnsaved,
  saveFirstInstructions,
} from "./unsaved-instructions.ts";

// Making a new agent: a bare canvas with the agent itself on it, the living
// Orb, from the press on New agent to its own page. Four steps of words
// come and go under it (new-agent-steps.tsx) in beats (stage-beats.ts).
// Nothing is written to core until Create is pressed: core makes the agent
// with access to nothing, then its instructions, audience, the tool classes
// turned on (`setAgentToolClass` with `appAudienceOf({ who: "same" })`) and
// its schedule are saved. If a later save fails, `makeSetupAgent` deletes
// the unfinished agent on retry, so changed answers leave no orphan behind.

/** The hour a schedule chosen here runs at, in the company's time zone. */
const scheduledAt = "09:00";

/** The beats of the stage, and how long the made agent has it to itself. */
export interface StageTimes extends Beats {
  finale: number;
}

const stageTimes: StageTimes = {
  ...stageBeats,
  finale: stageBeats.leave + durations.arrive,
};

/** Under reduced motion each step is simply there. */
const noTimes: StageTimes = { leave: 0, alone: 0, finale: 0 };

/** What the route reads from core before showing the guided steps. */
export interface NewAgentData {
  /** The names other agents already have. */
  taken: readonly string[];
  /** Whether the company lets people make agents of their own. */
  ownOn: boolean;
  /** Workspace connectors (connected first, then offered), which drift round the Orb. */
  connectors?: readonly SetupConnector[];
}

const templateOf = (key: string | undefined) =>
  agentTemplates.find((each) => each.key === key);

/** The step before each, where Back leads. */
const before: Partial<Record<SetupStep, SetupStep>> = {
  shape: "meet",
  tools: "shape",
  work: "tools",
};

/** Waits `ms`: whether it did, rather than being stopped by `signal` as the stage closes. */
const waitFor = async (ms: number, signal: AbortSignal): Promise<boolean> => {
  if (ms === 0 || signal.aborted) {
    return !signal.aborted;
  }
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const timer = setTimeout(() => {
    resolve(true);
  }, ms);
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
      resolve(false);
    },
    { once: true }
  );
  return await promise;
};

/** What the Orb does, from where the stage is. */
const orbStateOf = (step: SetupStep, busy: boolean): OrbState => {
  if (step === "made") {
    return "complete";
  }
  if (busy) {
    return "think";
  }
  return step === "shape" ? "listen" : "idle";
};

/** Whether `name` is another agent's already, whatever its capitals. */
const isTaken = (name: string, taken: readonly string[]): boolean => {
  const trimmed = name.trim();
  return (
    trimmed !== "" &&
    taken.some(
      (other) =>
        other.localeCompare(trimmed, undefined, { sensitivity: "base" }) === 0
    )
  );
};

/** `from` started again from the template `key`, keeping what the person typed or picked. */
const withTemplate = (
  from: Draft,
  key: string | undefined,
  taken: readonly string[],
  i18n: ReturnType<typeof useLingui>["i18n"]
): Draft => {
  const chosen = templateOf(key);
  if (chosen === undefined) {
    return from;
  }
  const keepName = from.ownName && from.name.trim() !== "";
  const free = chosen.names
    .map((name) => i18n._(name))
    .find((name) => !isTaken(name, taken));
  const name = keepName ? from.name : (free ?? "");
  const keepInstructions =
    from.ownInstructions && from.instructions.trim() !== "";
  return {
    ...from,
    template: chosen.key,
    writing: false,
    name,
    job: i18n._(chosen.job),
    palette: from.ownPalette ? from.palette : paletteFrom(name),
    instructions: keepInstructions
      ? from.instructions
      : instructionsOf(briefOf(chosen, i18n), i18n),
    ownName: keepName,
    ownInstructions: keepInstructions,
  };
};

/** The agent being shaped, started again once core says which names are free. */
const useDraft = (
  initialTemplate: string | undefined,
  company: boolean,
  data: NewAgentData | undefined
) => {
  const { t, i18n } = useLingui();
  const taken = data?.taken ?? [];
  const started = () =>
    withTemplate(
      {
        template: undefined,
        name: "",
        job: "",
        palette: paletteFrom(""),
        audience: company ? "everyone" : "me",
        schedule: "asked",
        toolClasses: new Set<CompanyToolClass>(),
        instructions: "",
        writing: false,
        ownName: false,
        ownPalette: false,
        ownInstructions: false,
      },
      initialTemplate,
      taken,
      i18n
    );
  const [draft, setDraft] = useState<Draft>(started);
  const [ready, setReady] = useState(data !== undefined);
  if (!ready && data !== undefined) {
    setReady(true);
    setDraft(started());
  }
  const name = draft.name.trim();
  const nameTaken = isTaken(name, taken);
  // Why it can't leave its shaping yet.
  let reason: string | undefined;
  if (name === "") {
    reason = t`Give your agent a name first.`;
  } else if (nameTaken) {
    reason = t`Another agent is called ${name}. Choose a different name.`;
  }
  return {
    draft,
    ready,
    name,
    nameTaken,
    reason,
    change: (changed: Partial<Draft>) => {
      setDraft((current) => ({ ...current, ...changed }));
    },
    /** Starts from the template `key`, or lets go of it when it is the one chosen. */
    pick: (key: string) => {
      setDraft(
        draft.template === key
          ? { ...draft, template: undefined }
          : withTemplate(draft, key, taken, i18n)
      );
    },
  };
};

/** Gives the agent just made what it was promised: its instructions, audience, tools and schedule. Whether its instructions were saved. */
const equip = async (
  session: Session,
  agent: Agent,
  draft: Draft,
  personId: string
): Promise<boolean> => {
  const { instructions } = draft;
  const told =
    instructions.trim() === "" ||
    (await saveFirstInstructions(session, agent.id, instructions));
  if (draft.audience === "me") {
    return told;
  }
  if (draft.audience === "everyone") {
    await session.connections.setAgentReach(agent.id, true, {
      who: "everyone",
    });
  }
  const sameAsCompany = appAudienceOf({ who: "same", teams: [] });
  await Promise.all(
    companyToolClasses
      .filter((toolClass) => draft.toolClasses.has(toolClass))
      .map(async (toolClass) => {
        await session.connections.setAgentToolClass(
          agent.id,
          toolClass,
          sameAsCompany
        );
      })
  );
  const cron =
    draft.schedule === "asked"
      ? undefined
      : cronOf(draft.schedule, scheduledAt);
  if (cron !== undefined) {
    const job = draft.job.trim();
    await session.connections.makeAgentWake(agent.id, {
      cron,
      personId,
      opening: job === "" ? draft.name.trim() : job,
    });
  }
  return told;
};

/** Makes the agent as `draft` has it, then, its stage cleared (`onMade`) for `finale` ms, opens its page. */
const useMakeAgent = (
  draft: Draft,
  personId: string,
  finale: number,
  onMade: () => void
) => {
  const navigate = useNavigate();
  const router = useRouter();
  const { busy, clear, failure, run } = useCoreAction();
  // The unfinished agent created by an earlier failed try, deleted on retry.
  const [created, setCreated] = useState<Agent>();
  // One per stage: whether it is still open, and whether an agent is being made.
  const closedRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  useEffect(() => {
    const closed = new AbortController();
    closedRef.current = closed;
    return () => {
      closed.abort();
    };
  }, []);

  /** Its page read ahead while the Orb is alone, so it lands on it whole; a failure is the page's own to say. */
  const readAhead = async (agent: string) => {
    try {
      await router.preloadRoute({ to: "/agents/$agent", params: { agent } });
    } catch {
      // Read again as the page opens.
    }
  };

  const make = async (): Promise<void> => {
    const closed = closedRef.current?.signal;
    if (inFlightRef.current || closed === undefined) {
      return;
    }
    inFlightRef.current = true;
    const previousId = created?.id;
    const made = await run(async (session) => {
      if (instructionsTooLong(draft.instructions)) {
        throw instructionFileErrors.create("instructions.too_large", {
          maxLength: instructionsMaxLength,
        });
      }
      const agent = await makeSetupAgent(
        session.connections,
        {
          name: draft.name.trim(),
          job: draft.job.trim(),
          face: faceOf(draft.palette),
          model: null,
          modelRole: null,
        },
        draft.audience === "me",
        created,
        () => {
          if (previousId !== undefined) {
            forgetUnsaved(previousId);
          }
          if (!closed.aborted) {
            setCreated(undefined);
          }
        }
      );
      if (!closed.aborted) {
        setCreated(agent);
      }
      return { agent, told: await equip(session, agent, draft, personId) };
    });
    if (made === undefined || closed.aborted) {
      inFlightRef.current = false;
      return;
    }
    onMade();
    void readAhead(made.agent.id);
    if (!(await waitFor(finale, closed))) {
      return;
    }
    announceArrival(made.agent.id);
    await navigate({
      to: "/agents/$agent",
      params: { agent: made.agent.id },
      ...pageTransitionAs("agent-made"),
    });
  };
  return { busy, clear, failure, make };
};

/** The stage itself, on screen before core has answered (`data` undefined): the Orb alone, then the first step. */
const NewAgentStage = ({
  initialTemplate,
  personId,
  company,
  data,
  times,
}: {
  initialTemplate: string | undefined;
  personId: string;
  company: boolean;
  data: NewAgentData | undefined;
  times: StageTimes;
}) => {
  const { t } = useLingui();
  const still = useReducedMotion();
  const scheduleNames = useScheduleNames();
  const { finale, ...beats } = still ? noTimes : times;
  const connectors = data?.connectors ?? [];
  const { draft, ready, name, nameTaken, reason, change, pick } = useDraft(
    initialTemplate,
    company,
    data
  );
  // With a starting point already chosen, straight to shaping it.
  const { step, phase, goTo, sceneRef } = useStageBeats<SetupStep>(
    templateOf(initialTemplate) === undefined ? "meet" : "shape",
    beats,
    ready
  );
  const { busy, clear, failure, make } = useMakeAgent(
    draft,
    personId,
    finale,
    () => {
      goTo("made");
    }
  );
  // Incremented for the Orb to nod at what was just chosen.
  const [nods, setNods] = useState(0);

  const stageRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shownStepRef = useRef<SetupStep>(step);
  // The keyboard goes with the step: to the stage while the Orb is alone on
  // it, then to the new step's heading; never as the page opens.
  useEffect(() => {
    if (shownStepRef.current === step) {
      return;
    }
    if (phase === "here" && headingRef.current !== null) {
      shownStepRef.current = step;
      headingRef.current.focus();
    } else {
      stageRef.current?.focus();
    }
  }, [step, phase]);

  const nod = () => {
    setNods((count) => count + 1);
  };
  // What went wrong last time no longer holds once an answer changes.
  const edit = (changed: Partial<Draft>) => {
    clear();
    change(changed);
  };
  const go = (next: SetupStep) => {
    clear();
    goTo(next);
  };

  const forCompany = company && draft.audience !== "me";
  const back = before[step];
  const copy = { headingRef, leaving: phase === "leaving" };
  const steps: Record<SetupStep, ReactNode> = {
    meet: (
      <MeetStep
        {...copy}
        onContinue={() => {
          go("shape");
        }}
      />
    ),
    shape: (
      <ShapeStep
        draft={draft}
        {...copy}
        nameTaken={nameTaken}
        onContinue={() => {
          go("tools");
        }}
        onInstructions={(instructions) => {
          edit({ instructions, ownInstructions: true });
        }}
        onJob={(job) => {
          edit({ job });
        }}
        onName={(typed) => {
          edit({
            name: typed,
            ownName: typed.trim() !== "",
            palette: draft.ownPalette
              ? draft.palette
              : paletteFrom(typed.trim()),
          });
        }}
        onPalette={(palette) => {
          edit({ palette, ownPalette: true });
          nod();
        }}
        onTemplate={(key) => {
          pick(key);
          nod();
        }}
        onWrite={() => {
          // A template's words make way; the person's own stay.
          edit({
            writing: !draft.writing,
            template: undefined,
            instructions: draft.ownInstructions ? draft.instructions : "",
          });
        }}
        reason={reason}
      />
    ),
    tools: (
      <ToolsStep
        agentName={name}
        connectors={connectors}
        forCompany={forCompany}
        {...copy}
        onContinue={() => {
          go("work");
        }}
        onToggle={(toolClass, on) => {
          const toolClasses = new Set(draft.toolClasses);
          if (on) {
            toolClasses.add(toolClass);
            nod();
          } else {
            toolClasses.delete(toolClass);
          }
          edit({ toolClasses });
        }}
        toolClasses={draft.toolClasses}
      />
    ),
    work: (
      <WorkStep
        busy={busy}
        company={company}
        draft={draft}
        failure={failure}
        {...copy}
        onAudience={(audience) => {
          edit({
            audience,
            // One of the person's own works with their own apps.
            ...(audience === "me"
              ? { toolClasses: new Set<CompanyToolClass>() }
              : {}),
          });
          nod();
        }}
        onContinue={() => {
          void make();
        }}
        onInstructions={(instructions) => {
          edit({ instructions, ownInstructions: true });
        }}
        onSchedule={(schedule) => {
          edit({ schedule });
          nod();
        }}
        own={data?.ownOn ?? false}
      />
    ),
    made: null,
  };
  return (
    <div {...stylex.props(newAgentStyles.canvas)}>
      {step === "made" ? null : (
        <StageCorner
          busy={busy}
          onBack={
            back === undefined
              ? undefined
              : () => {
                  go(back);
                }
          }
        />
      )}
      <div {...stylex.props(newAgentStyles.scroll)}>
        <section
          aria-label={t`New agent`}
          data-phase={phase}
          ref={stageRef}
          tabIndex={-1}
          {...stylex.props(newAgentStyles.stage)}
        >
          <StageScene
            connectors={connectors.slice(0, haloConnectorLimit)}
            name={name}
            nodOn={String(nods)}
            palette={draft.palette}
            phase={phase}
            ref={sceneRef}
            schedule={draft.audience === "me" ? undefined : draft.schedule}
            state={orbStateOf(step, busy)}
            step={step}
            toolsOn={forCompany && draft.toolClasses.size > 0}
            when={
              draft.audience === "me"
                ? t`Just for you`
                : scheduleNames[draft.schedule]
            }
          />
          {phase === "alone" ? null : steps[step]}
          {step === "made" ? (
            <StageStatus>{t`${name} is ready.`}</StageStatus>
          ) : null}
        </section>
      </div>
    </div>
  );
};

/**
 * The new agent's page, drawn immediately: the Orb is on its canvas before
 * core answers, so the view transition (`styles.css` `agent-new`) lands on
 * it, and stays the same Orb once the first step's words rise in under it.
 */
export const NewAgent = ({
  page,
  initialTemplate,
  personId,
  company,
  times = stageTimes,
}: {
  page: Promise<Loaded<NewAgentData>>;
  initialTemplate?: string | undefined;
  /** The person making it: a schedule chosen here works for them. */
  personId: string;
  /** Whether they may make one for the company: its admins. */
  company: boolean;
  /** How long each beat lasts; tests may pass none. */
  times?: StageTimes;
}) => {
  const { t } = useLingui();
  const answer = useAnswered(page);
  // Keep the last ready read so sidebar-driven router invalidations never reset
  // the person's progress mid-setup.
  const [read, setRead] = useState<Loaded<NewAgentData>>();
  const keeps = read?.state === "ready" && answer?.state !== "ready";
  if (answer !== undefined && answer !== read && !keeps) {
    setRead(answer);
  }
  if (read !== undefined && read.state !== "ready") {
    return (
      <PageNotLoaded
        crumbs={[{ label: t`Agents`, to: "/agents" }, { label: t`New agent` }]}
        page={read}
      />
    );
  }
  if (read !== undefined && !read.data.ownOn && !company) {
    return <Navigate replace to="/agents" />;
  }
  return (
    <NewAgentStage
      company={company}
      data={read?.data}
      initialTemplate={initialTemplate}
      personId={personId}
      times={times}
    />
  );
};
