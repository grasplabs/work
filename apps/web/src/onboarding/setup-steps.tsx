import { Button } from "@grasp-os/ui/components/button";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ComponentType } from "react";

import { TopError } from "../frame/top-error.tsx";
import { chooseLocale, isLocale } from "../i18n.ts";
import { useOrganizationAiDisabled } from "../settings/ai-provider-fields.tsx";
import { AiChoice, aiKeyForm, firstWay, useChooseGrasp } from "./ai-choice.tsx";
import type { AiWay } from "./ai-choice.tsx";
import { CalmStep } from "./calm-frame.tsx";
import { CompanyStep } from "./company-step.tsx";
import { DocumentsStep } from "./documents-step.tsx";
import { ForgetKickoff } from "./forget-kickoff.tsx";
import { ForgetTeams } from "./forget-teams.tsx";
import { LanguageCards } from "./language-cards.tsx";
import { LeadsStep } from "./leads-step.tsx";
import { PlanStory } from "./plan-story.tsx";
import { afterAi } from "./setup.ts";
import type { SetupStep } from "./setup.ts";
import { smoothly } from "./smoothly.ts";
import { SourcesStep } from "./sources-step.tsx";
import { useRefresh } from "./step-parts.ts";
import type { StepProps } from "./step-parts.ts";
import { useAnswer, useLeaving } from "./step-voice.tsx";
import { TeamStep } from "./team-step.tsx";
import { aiFrom } from "./unsaved.ts";
import { aiDraft } from "./visit.ts";

export type { SetupData, StepProps } from "./step-parts.ts";
export { directoryProblemOf } from "./company-step.tsx";

// One screen of the setup, by step, in the calm frame (calm-frame.tsx):
// a serif title in Stephen's voice, one line, the step's own content and
// its own button. What a step keeps goes to core: who works where, who
// leads which team and which teams take part, the documents and the
// answers to their questions, what the admin chose about what Grasp may
// connect, and when the interviews run. What needs the admin: the steps
// people told two ways and nobody could explain, settled in core, and
// letting Grasp's mail through, which this browser keeps.

const styles = stylex.create({
  stack: { display: "grid", gap: space[4] },
});

/** A language other than the page's was picked a moment ago: the page drawn anew in it knows. */
let languagePicked = false;

/**
 * What Stephen says of the language as the next step arrives, in the
 * language just chosen: each language's words name that language.
 */
const talkingIn = msg({
  message: "Great, we’ll continue in English.",
  comment:
    "Stephen, as the next step arrives, in the language just chosen. Name your own language, not English: in Dutch “Helder, dan gaan we verder in het Nederlands.”",
});

/** What Stephen says of the AI chosen, as the next step arrives. */
const aiChosen = {
  grasp: msg`Great, Grasp AI is ready.`,
  own: msg`Your API key is working. The AI is ready.`,
};

/** What Stephen answers as the admin picks their own key. */
const ownKey = msg`Sure—paste your key and I’ll check that it works.`;

/**
 * The welcome: the language, chosen from five cards; a press chooses it
 * and goes on. Coming back, the language in use is marked. The admin can
 * also forget the kickoff here, the first conversation Grasp had, and
 * erase the company's teams from the Brain.
 */
const Welcome = ({ data, onward }: StepProps) => {
  const { t, i18n } = useLingui();
  const refresh = useRefresh();
  const [picked, setPicked] = useState(languagePicked);
  const { admin } = data;
  useLeaving(talkingIn);
  return (
    <CalmStep
      body={null}
      centred
      spoken={
        admin === ""
          ? t`Hi, I’m Stephen. I’ll guide you through setting up Grasp—it only takes a few minutes. To start, which language do you speak?`
          : t`Hi ${admin}, I’m Stephen. I’ll guide you through setting up Grasp—it only takes a few minutes. To start, which language do you speak?`
      }
      // The screen says only what to do; Stephen does the greeting (Ruben:
      // "pick your language, nothing more").
      title={t`Pick your language`}
    >
      <div {...stylex.props(styles.stack)}>
        <LanguageCards
          chosen={picked && isLocale(i18n.locale) ? i18n.locale : null}
          onPick={(locale) => {
            // The language and the next screen arrive together, in one quiet fade.
            void smoothly(async () => {
              setPicked(true);
              languagePicked = true;
              await chooseLocale(locale);
              await onward();
            });
          }}
        />
        <ForgetKickoff kickoff={data.view.kickoff} onForgotten={refresh} />
        <ForgetTeams onErased={refresh} teamsInBrain={data.view.teamsInBrain} />
      </div>
    </CalmStep>
  );
};

/** What the AI step says on the screen, and what Stephen says of it. */
const useAiWords = (
  ai: StepProps["data"]["ai"]
): { body: string; spoken: string } => {
  const { t } = useLingui();
  const disabled = useOrganizationAiDisabled(
    ai?.listing.grasp.available === true
  );
  // On screen only what to do; Stephen says why (Ruben: no fluff with the sound off).
  // What Stephen tells about it, as a tutor would: why it's asked, then the
  // choice as it stands on the screen, neither way pressed on them (Ruben:
  // "je moet mensen wel gewoon de keuze altijd geven").
  // Of the language just picked, he has already said a word as the step arrived (talkingIn).
  const because = t`Everything I do—reading your documents, running the interviews, and putting together the plan—runs on AI.`;
  if (ai === null) {
    // Core couldn't say: no providers are shown, so nothing is asked of them here.
    return {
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
      body = t`Your organization uses Grasp AI.`;
    }
    return { body, spoken: body };
  }
  if (grasp.available) {
    return {
      body: t`Choose who provides AI for your organization.`,
      spoken: `${because} ${t`Grasp AI is ready right away. For Organization AI, enter your company’s provider key.`}`,
    };
  }
  if (ai.ready) {
    return {
      body: t`Your API key is connected.`,
      spoken: `${because} ${t`Your own key is connected and works. You can keep it, or change it here.`}`,
    };
  }
  return {
    body: t`Paste an API key from your provider. You pay them directly.`,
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
  // Picked and not taken yet, it is as they left it (visit.ts).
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
  const { body, spoken } = useAiWords(ai);
  const canContinue = ready || way === "own" || graspOffered;
  const busy = grasp.busy || connecting;
  return (
    <CalmStep
      body={body}
      end={
        canContinue ? (
          <Button
            disabled={busy}
            onClick={() => {
              void onContinue();
            }}
            size="lg"
            status={busy ? "loading" : "idle"}
          >
            {revoked ? t`Switch to Grasp AI` : t`Continue`}
          </Button>
        ) : null
      }
      spoken={spoken}
      title={t`Choose the AI Grasp runs on`}
    >
      <AiChoice
        ai={ai}
        onConnecting={setConnecting}
        onReady={onReady}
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
    </CalmStep>
  );
};

/**
 * The setup's last screen: what happens next, told as a small story with
 * what the admin just chose in it, and from there into the platform
 * (plan-story.tsx).
 */
const About = ({ data, onward, path }: StepProps) => (
  <PlanStory data={data} onward={onward} path={path} />
);

/** One screen per step. */
const bodies: Record<SetupStep, ComponentType<StepProps>> = {
  welcome: Welcome,
  ai: Ai,
  about: About,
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
