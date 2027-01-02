import { Button } from "@grasp-os/ui/components/button";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { ComponentType } from "react";

import { TopError } from "../frame/top-error.tsx";
import { useOrganizationAiDisabled } from "../settings/ai-provider-fields.tsx";
import {
  AiChoice,
  aiKeyForm,
  firstWay,
  keyInUse,
  useChooseGrasp,
} from "./ai-choice.tsx";
import type { AiWay } from "./ai-choice.tsx";
import { CompanyStep } from "./company-step.tsx";
import { DocumentsStep } from "./documents-step.tsx";
import { LeadsStep } from "./leads-step.tsx";
import { ReadyStep } from "./ready-step.tsx";
import { CardStep } from "./setup-card.tsx";
import { aiDraft } from "./setup-drafts.ts";
import { afterAi } from "./setup.ts";
import type { SetupStep } from "./setup.ts";
import { SourcesStep } from "./sources-step.tsx";
import type { StepProps } from "./step-parts.ts";
import { useAnswer, useLeaving } from "./step-voice.tsx";
import { TeamStep } from "./team-step.tsx";
import { aiFrom } from "./unsaved.ts";
import { WelcomeStep } from "./welcome-step.tsx";

export type { SetupData, StepProps } from "./step-parts.ts";
export { directoryProblemOf } from "./company-step.tsx";

// One screen of the setup, by step, on its card (setup-card.tsx): a serif
// title in Stephen's voice, at most one line, the step's own content and
// the one button. What a step keeps goes to core: who works where, who
// leads which team and which teams take part, the documents and the
// answers to their questions, what the admin chose about what Grasp may
// connect, and when the interviews run.

/** What Stephen says of the AI chosen, as the next step arrives. */
const aiChosen = {
  grasp: msg`Great, Grasp AI is ready.`,
  own: msg`Your API key is working. The AI is ready.`,
};

/** What Stephen answers as the admin picks their own key. */
const ownKey = msg`Sure—paste your key and I’ll check that it works.`;

/** What the AI step says on the screen, and what Stephen says of it. */
const useAiWords = (
  ai: StepProps["data"]["ai"]
): { title: string; body: string; spoken: string } => {
  const { t } = useLingui();
  const title = t`Which AI should Grasp use?`;
  const disabled = useOrganizationAiDisabled(
    ai?.listing.grasp.available === true
  );
  // On screen only what to do; Stephen says why (Ruben: no fluff with the sound off).
  // What Stephen tells about it, as a tutor would: why it's asked, then the
  // choice as it stands on the screen, neither way pressed on them (Ruben:
  // "je moet mensen wel gewoon de keuze altijd geven").
  const because = t`I need AI to read your documents, hold the interviews and write your report.`;
  if (ai === null) {
    // Core couldn't say: no providers are shown, so nothing is asked of them here.
    return {
      title,
      body: t`You can also set this up later in Settings.`,
      spoken: `${because} ${t`Don’t let it hold you up, you can set it up later in Settings.`}`,
    };
  }
  const { access, grasp, source } = ai.listing;
  if (!access.organization) {
    let body = t`Grasp AI is unavailable. Contact Grasp support.`;
    if (source === "own") {
      body = disabled;
    } else if (grasp.available) {
      body = t`Your company uses Grasp AI.`;
    }
    return { title, body, spoken: body };
  }
  const inUse = keyInUse(ai);
  if (inUse !== null) {
    const { name } = inUse;
    return {
      title: t`Grasp runs on ${name}`,
      body: t`This AI reads your documents, holds the interviews and writes your report. It runs on your own API key, so you pay ${name} directly.`,
      spoken: `${because} ${t`Your own key is connected and works. You can keep it, or change it here.`}`,
    };
  }
  if (grasp.available) {
    return {
      title,
      body: because,
      spoken: `${because} ${t`With Grasp AI we arrange it for you, and it works right away. Does your company have its own account with an AI provider? Then you can use its key.`}`,
    };
  }
  return {
    title,
    body: t`I need AI to read your documents, hold the interviews and write your report. Choose a provider and paste your company’s API key. You pay them directly.`,
    spoken: `${because} ${t`Paste a key from your company’s provider here. You pay them directly, and I’ll check that it works.`}`,
  };
};

/**
 * The AI Grasp runs on, said plainly: nothing works without one (Ruben:
 * "which AI should we use" was too vague). Our own system is the first
 * way and Continue takes it in one press; a key of their own is the
 * other. Until a model answers on their own key, the key block's own
 * button is the way on.
 */
const Ai = ({ data, askedFor, path, go, onward }: StepProps) => {
  const { t } = useLingui();
  const { ai } = data;
  // Picked and not taken yet, it is as they left it (setup-drafts.ts).
  const from = ai === null ? "" : aiFrom(ai);
  const [picked, setPicked] = useState<AiWay>(
    () => (ai === null ? undefined : aiDraft.of(from)) ?? firstWay(ai)
  );
  const canConnect = ai?.listing.access.organization !== false;
  const way = canConnect ? picked : "grasp";
  const answer = useAnswer([ownKey]);
  // Left with a way that works: our own system, or a key of their own that answered (the setup
  // holds them here until one does). Core couldn't say: nothing to answer.
  useLeaving(ai === null ? null : aiChosen[way]);
  const grasp = useChooseGrasp();
  const ready = ai === null || ai.ready;
  const graspOffered = ai?.listing.grasp.available === true;
  // On to the step they asked for, for an admin the setup held here on the way; else the next.
  const onReady = () => {
    const next = afterAi(askedFor, path);
    if (next === undefined) {
      void onward();
    } else {
      go(next);
    }
  };
  const [connecting, setConnecting] = useState(false);
  // Ours, once core has it chosen. Their own: a key in the form is sent (the
  // block tests it, and goes on once it answers); else a key already in use goes on.
  const onContinue = async () => {
    if (way === "own") {
      const form = document.querySelector(`#${aiKeyForm}`);
      if (form instanceof HTMLFormElement) {
        form.requestSubmit();
      } else if (ready) {
        onReady();
      }
      return;
    }
    const onOurs = ready && ai?.listing.source === "grasp";
    if (!onOurs && !(await grasp.choose())) {
      return;
    }
    onReady();
  };
  const revoked = !canConnect && ai?.listing.source === "own";
  const { title, body, spoken } = useAiWords(ai);
  const [replacing, setReplacing] = useState(false);
  const inUse = canConnect && way === "own" && keyInUse(ai) !== null;
  const canContinue = ready || way === "own" || graspOffered;
  const busy = grasp.busy || connecting;
  return (
    <CardStep
      body={body}
      end={
        canContinue ? (
          <>
            <Button
              disabled={busy}
              onClick={() => {
                void onContinue();
              }}
              status={busy ? "loading" : "idle"}
            >
              {revoked ? t`Switch to Grasp AI` : t`Continue`}
            </Button>
            {inUse ? (
              <Button
                disabled={busy}
                onClick={() => {
                  setReplacing(!replacing);
                }}
                variant="ghost"
              >
                {replacing ? t`Keep this key` : t`Replace key`}
              </Button>
            ) : null}
          </>
        ) : null
      }
      spoken={spoken}
      title={title}
    >
      <AiChoice
        ai={ai}
        onConnecting={setConnecting}
        onReady={onReady}
        onReplaced={() => {
          setReplacing(false);
        }}
        replacing={replacing}
        onWay={(next) => {
          if (next === "own" && way !== "own") {
            answer(ownKey);
          } else if (next !== "own") {
            // Clicked back before he answered: nothing to answer.
            answer(null);
          }
          if (ai !== null) {
            aiDraft.keep(from, next);
          }
          setPicked(next);
        }}
        way={way}
      />
      <TopError>{grasp.failure}</TopError>
    </CardStep>
  );
};

/** One screen per step. */
const bodies: Record<SetupStep, ComponentType<StepProps>> = {
  welcome: WelcomeStep,
  ai: Ai,
  about: ReadyStep,
  company: CompanyStep,
  sources: SourcesStep,
  documents: DocumentsStep,
  leads: LeadsStep,
  team: TeamStep,
};

export const SetupStepBody = ({
  step,
  ...props
}: StepProps & { step: SetupStep }) => {
  const Body = bodies[step];
  return <Body {...props} />;
};
