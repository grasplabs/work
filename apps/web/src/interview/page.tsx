import type {
  InterviewProgress,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import { interviewerName } from "@grasp-os/shared/onboarding";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, MessageSquareIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { formatDateTime, formatDay } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import { useMinute } from "../hooks/use-minute.ts";
import { isLocale } from "../i18n.ts";
import type { Pose } from "../onboarding/field/engine.ts";
import { beside } from "../onboarding/field/poses.ts";
import {
  deleteInterview,
  giveFeedback,
  inLab,
  interviewRecorder,
  isRefused,
  participate,
  remindLater,
  withdrawInterview,
} from "./api.ts";
import { Actions, Page, Words } from "./calm-screen.tsx";
import { Closed, DeleteInterview } from "./closed.tsx";
import { SaveTrouble } from "./composer.tsx";
import { besideQuery, Conversation } from "./conversation.tsx";
import {
  Countdown,
  secondsLeft,
  useCountdownMarks,
  useNow,
} from "./countdown.tsx";
import { DevJump } from "./dev-jump.tsx";
import { Frame, tool } from "./frame.tsx";
import {
  guideVoicing,
  resetLabGuide,
  useGuided,
  useGuideOpening,
} from "./guide.tsx";
import {
  forgetInterview,
  keepNow,
  keptCompleted,
  isHeld,
  onTaken,
  progressNow,
  update,
  useProgress,
  useSaveState,
} from "./kept.ts";
import { useVoiceConnecting, warmAgent } from "./live.ts";
import {
  clocked,
  loopCompany,
  loopFirstName,
  setLoopCompany,
  setLoopName,
  setLoopWords,
  setVoiceOnly,
  startLoop,
  startVisit,
  doneNow,
  pausedAtEnd,
  stopLoop,
  timeIsUp,
  useLoop,
  useNotThem,
  useStoppedForNow,
} from "./loop.ts";
import { hangUp, reachMic } from "./mic.ts";
import {
  begun,
  feedbackWords,
  isTalking,
  leftFor,
  rated,
  reopened,
  resumed,
  timeUpSecondsLeft,
} from "./progress.ts";
import {
  recordingHold,
  useNextCall,
  useRecordingStatus,
  useResearch,
} from "./research.tsx";
import type { Research } from "./research.tsx";
import { RoleAgain, RoleBriefing } from "./role.tsx";
import { SoundCheck } from "./sound-check.tsx";
import {
  prepareSentences,
  setSound,
  soundIsOn,
  unlockAudio,
} from "./speech.ts";
import {
  Consent,
  NotNow,
  Paused,
  PickLanguage,
  remindTimes,
  Reminded,
} from "./start.tsx";
import type { RemindAt } from "./start.tsx";
import { useLoopWords } from "./words.ts";

// Someone's interview, as their own link opens it: full screen, outside
// the app, in the calm frame (frame.tsx). First one screen to agree, with
// its quiet way out (start.tsx); then the conversation, Stephen's line
// on a stage over the card they answer in, the minutes left over it
// (conversation.tsx); at the end of the minutes, or when Stephen gets
// there, the read-back; then his thanks (closed.tsx). The header holds the
// transcript and the pause while they talk, and the way to delete what was
// said once there is something to delete. Nothing on the page scrolls but
// a screen's own room.

/**
 * Where they are before the conversation: the start, or one of its ways out; in a research
 * interview, once they agreed, their role and the sound check.
 */
type Before =
  | { at: "language" }
  | { at: "start" }
  | { at: "not-now" }
  | { at: "reminded"; picked: RemindAt }
  | { at: "role" }
  | { at: "check" };

const onBeside = (listener: () => void): (() => void) => {
  const query = window.matchMedia(besideQuery);
  query.addEventListener("change", listener);
  return () => {
    query.removeEventListener("change", listener);
  };
};

/**
 * Runs the conversation until stopped: from the next task, not at once, so
 * a screen mounted and taken down in the same go (React's strict mode, a
 * render that only flashes by) opens nothing; no longer than that, as it
 * opens after a press they wait on.
 */
const runLoop = (): (() => void) => {
  const id = window.setTimeout(startLoop, 0);
  const stopTaken = onTaken(() => {
    // The copy kept elsewhere is the interview now: the conversation goes on from it.
    window.clearTimeout(id);
    stopLoop({ keep: false });
    if (progressNow().person !== "completed") {
      startLoop();
    }
  });
  return () => {
    window.clearTimeout(id);
    stopTaken();
    stopLoop();
  };
};

/** Does `then` when Escape is pressed, wherever the cursor is, until stopped. */
const onEscape = (then: () => void): (() => void) => {
  const putAway = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      then();
    }
  };
  window.addEventListener("keydown", putAway);
  return () => {
    window.removeEventListener("keydown", putAway);
  };
};

/** In the conversation, and core holds that they agreed to take part. */
const inConversation = (progress: InterviewProgress): boolean =>
  isTalking(progress) && progress.told;

/**
 * Lab participants can erase their interview at any time after consent
 * (`agreed`), also before the first word: on their role, the sound check,
 * or back on the link before it started.
 */
const deletable = (
  progress: InterviewProgress,
  session: InterviewSession,
  withdrawn: boolean,
  research: { agreed: boolean } | null
): boolean => {
  if (session.readOnly) {
    return false;
  }
  if (research !== null) {
    return (progress.told || research.agreed) && !withdrawn;
  }
  // Completed as core opened it, though something in it is still to agree to (`resumed`).
  const wasCompleted =
    session.progress?.person === "completed" && !progress.adding;
  return (
    (progress.person === "completed" ||
      wasCompleted ||
      session.closed ||
      withdrawn) &&
    progress.lines.length > 0
  );
};

/** Deleting the interview: whether it is, and why it didn't work when it didn't. */
const useDeleting = () => {
  const research = useResearch();
  const [deleted, setDeleted] = useState<"no" | "deleting" | "yes">("no");
  const [removingDeleted, setRemovingDeleted] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState<string | null>(null);
  const remove = async (): Promise<void> => {
    if (!isHeld()) {
      return;
    }
    setDeleted("deleting");
    // Deleting takes the recordings with it: none is taken from the press on.
    research?.recording?.halt();
    const answer = await deleteInterview();
    if (isRefused(answer)) {
      setDeleted("no");
      setDeleteFailed(answer.message);
      return;
    }
    forgetInterview();
    // A research interview can be deleted from its sound check: the microphone it held goes too.
    if (research !== null) {
      hangUp();
    }
    setDeleteFailed(null);
    setRemovingDeleted(answer.removing === true);
    setDeleted("yes");
  };
  return { deleted, removingDeleted, deleteFailed, remove };
};

/** Withdrawing: whether they did, and why it didn't work when it didn't. */
const useWithdrawing = (session: InterviewSession) => {
  const research = useResearch();
  const [withdrawn, setWithdrawn] = useState(session.withdrawn);
  // Still being removed, as core said when the page opened, until it isn't.
  const [removing, setRemoving] = useState(session.removing);
  const [withdrawFailed, setWithdrawFailed] = useState<string | null>(null);
  const withdraw = async (): Promise<void> => {
    if (!isHeld()) {
      return;
    }
    // A research interview is erased by it, recordings and all.
    research?.recording?.halt();
    const answer = await withdrawInterview();
    if (isRefused(answer)) {
      setWithdrawFailed(answer.message);
      return;
    }
    if (research !== null) {
      forgetInterview();
      hangUp();
    }
    setWithdrawFailed(null);
    setRemoving(answer.removing === true);
    setWithdrawn(true);
  };
  return {
    withdrawn,
    erased: research !== null && withdrawn,
    removing,
    withdrawFailed,
    withdraw,
  };
};

/** Withdrawing is offered while they take part and haven't withdrawn. */
const withdrawOffered = (
  withdrawn: boolean,
  told: boolean,
  withdraw: () => Promise<void>
): (() => void) | undefined =>
  withdrawn || !told
    ? undefined
    : () => {
        void withdraw();
      };

/** What the conversation says by itself follows the language on screen. */
const useWordsOnScreen = (): void => {
  const { i18n } = useLingui();
  const loopWords = useLoopWords(isLocale(i18n.locale) ? i18n.locale : "en");
  useEffect(() => {
    setLoopWords(loopWords);
  });
};

/**
 * Back to talking, for whoever types: the microphone is asked for again,
 * and given, the conversation goes on out loud from where it is.
 */
const talkAgain = async (): Promise<void> => {
  unlockAudio();
  if (!(await reachMic())) {
    // Still refused: the line over the card stays.
    return;
  }
  setSound(true);
  update((now) => ({ ...now, mode: "talk" }));
  stopLoop();
  startLoop();
};

/** The header while they talk: the transcript. The pause is his orb itself: press him (Ruben). */
const TalkActions = ({
  transcript,
  onTranscript,
}: {
  transcript: boolean;
  onTranscript: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Button
      aria-expanded={transcript}
      aria-label={t`Transcript`}
      // Where what they said is seen going while the transcript is closed (heard.tsx).
      data-transcript-button=""
      onClick={(event) => {
        onTranscript();
        // Pressed with a pointer, it lets go of focus: a key pressed later (Escape, to close it)
        // would otherwise turn the press into keyboard focus and draw the ring round it.
        if (event.detail > 0) {
          event.currentTarget.blur();
        }
      }}
      size={tool.button}
      tooltip={t`Transcript`}
      variant={transcript ? "secondary" : "ghost"}
    >
      <Icon icon={MessageSquareIcon} />
    </Button>
  );
};

/** The interviews are over: what was said can be deleted, no more. */
const Over = () => {
  const { t } = useLingui();
  return (
    <Page>
      <Words
        line={t`Thank you for your time.`}
        title={t`The interviews are over.`}
      />
    </Page>
  );
};

/** They deleted it; or, while what the Brain kept of it is still being removed, they are told that instead. */
const Deleted = ({ removing }: { removing: boolean }) => {
  const research = useResearch();
  const { t } = useLingui();
  const confirmation = removing
    ? t`Deleted. What the Brain kept of it is being removed.`
    : t`Deleted. Nothing you said is kept.`;
  return (
    <Page>
      <Words
        live
        title={
          research === null
            ? confirmation
            : t`Your interview and any recordings have been deleted.`
        }
      />
    </Page>
  );
};

/**
 * They withdrew: what they said stays theirs to read and delete, and
 * nothing of it is used; or, while what the Brain kept of it is still
 * being removed, they are told that instead.
 */
const Withdrawn = ({
  removing,
  readOnly,
}: {
  removing: boolean;
  /** The link's 7 days are over: it is no longer theirs to delete here. */
  readOnly: boolean;
}) => {
  const { t } = useLingui();
  return (
    <Page>
      <Words
        line={
          readOnly
            ? t`It stays here for you to read.`
            : t`It stays here for you to read. You can still delete it.`
        }
        live
        title={
          removing
            ? t`You withdrew. What the Brain kept of it is being removed.`
            : t`You withdrew. Nothing you said is used from now on.`
        }
      />
    </Page>
  );
};

/**
 * They stopped the recording an interview needs, which ended their taking
 * part: the recordings are deleted, the transcript stays until they
 * delete the interview or it expires, and nothing resumes it.
 */
const LeftResearch = ({
  until,
  readOnly,
}: {
  until: string;
  readOnly: boolean;
}) => {
  const { t } = useLingui();
  return (
    <Page>
      <Words
        line={
          readOnly
            ? t`Grasp deleted the recordings of your interview. Your transcript is kept until ${until}.`
            : t`Grasp deleted the recordings of your interview. Your transcript is kept until ${until}, unless you delete your interview first.`
        }
        live
        title={t`You stopped taking part`}
      />
    </Page>
  );
};

/**
 * Whether they picked their language on this visit. A new language remounts the
 * whole page, so the pick lives outside it, or they would be asked again.
 */
let languagePicked = false;
/** The research step they agreed their way to on this visit, kept the same way through a new language. */
let readying: "role" | "check" | null = null;

// A language change remounts the page with the same API. A different
// invitation must start with its own language, role and consent.
let currentVisit: object | undefined;
export const enterResearchVisit = (
  visit: object,
  languageChosen = false
): void => {
  if (visit !== currentVisit) {
    currentVisit = visit;
    resetLabGuide();
    languagePicked = languageChosen;
    readying = null;
  }
};

/** Before the conversation: the start, and its ways out. */
const BeforeTalk = ({
  session,
  closes,
  onLanguage,
  onAgreed,
}: {
  session: InterviewSession;
  closes: string;
  /** The language is chosen: from now on the header offers to change it. */
  onLanguage: () => void;
  /** Core keeps their yes to a research interview: from now on it can be deleted. */
  onAgreed: () => void;
}) => {
  const research = useResearch();
  const who = interviewerName;
  // Once consent is stored, a reload before the first turn must not
  // present a fresh (and possibly contradictory) recording choice.
  const firstStep = research?.persona === undefined ? "check" : "role";
  const afterLanguage = research?.participating === true ? firstStep : "start";
  // First the language they talk in, then the welcome in it.
  const [before, setBefore] = useState<Before>(() =>
    languagePicked ? { at: readying ?? afterLanguage } : { at: "language" }
  );
  const ready = (at: "role" | "check"): void => {
    readying = at;
    setBefore({ at });
  };
  // The guide that follows their yes, when it does: its first words are fetched while they read
  // the start, and the voice's own code, so he is heard the moment they agree.
  // Only for whoever the guide is shown to (`useTalkingAt`): one back with lines said already
  // goes straight into the conversation.
  const guided = useGuided();
  const { lines } = useProgress();
  const willGuide = !guided && lines.length === 0;
  const opening = useGuideOpening(loopFirstName(), loopCompany());
  const atStart = before.at === "start";
  useEffect(() => {
    if (research === null && atStart && willGuide && soundIsOn()) {
      prepareSentences(opening, guideVoicing);
      warmAgent();
    }
  }, [research, atStart, willGuide, opening]);
  const [refusal, setRefusal] = useState<string | null>(null);
  // A second press while core is asked does nothing.
  const [asking, setAsking] = useState(false);
  const toStart = (): void => {
    setRefusal(null);
    setBefore({ at: "start" });
  };
  // Read and set at once, unlike `asking`, which a press in the same tick
  // still reads as before: a double click agrees once.
  const agreeing = useRef(false);
  /** Core keeps that they take part, then they talk; or it says why not. */
  const agree = async (record = false, training = false): Promise<void> => {
    // Their press lets his voice be heard: asked for now, not once core answered.
    unlockAudio();
    if (!isHeld() || agreeing.current) {
      return;
    }
    // Without the guide the conversation opens once core answered: the microphone is asked for on
    // this press, before anything is waited on, as the browser allows it only in answer to one.
    // With it, on "I'm ready" (guide.tsx), after he told them how it works.
    const guiding = !guided && progressNow().lines.length === 0;
    // A research interview asks for the microphone only in its sound check, after this.
    const opensTalk =
      research === null && !guiding && progressNow().person !== "completed";
    if (opensTalk) {
      void reachMic();
    }
    agreeing.current = true;
    setAsking(true);
    // Recording is asked for beside taking part, and only where it is offered.
    const answer =
      research?.recording?.available === true
        ? await research.recording.participate(record, training)
        : await participate();
    agreeing.current = false;
    setAsking(false);
    if (isRefused(answer)) {
      // Nothing opens: the microphone asked for on the press is let go of.
      if (opensTalk) {
        hangUp();
      }
      setRefusal(answer.message);
      return;
    }
    setRefusal(null);
    if (research !== null) {
      onAgreed();
      // Spoken only: their role, when they play one, and a check of their sound come first.
      ready(firstStep);
      return;
    }
    // Voice first: whoever has no microphone here is told so, and types.
    setSound(true);
    update((now) => begun(now, Date.now(), "talk"));
  };
  // The times to be reminded at, while any is left before the interviews
  // close; none where Grasp can't email them a reminder.
  const now = useMinute();
  const times =
    research === null && session.reminds
      ? remindTimes(now, session.closes)
      : [];
  /** Core keeps the time they picked and sends the reminder then; or it says why not. */
  const remind = async (picked: RemindAt): Promise<void> => {
    if (!isHeld() || asking) {
      return;
    }
    setAsking(true);
    const answer = await remindLater(picked.at.toISOString());
    setAsking(false);
    if (isRefused(answer)) {
      setRefusal(answer.message);
      return;
    }
    setRefusal(null);
    // The time as core keeps it, never this page's own.
    setBefore({
      at: "reminded",
      picked: { id: picked.id, at: new Date(answer.at) },
    });
  };
  switch (before.at) {
    case "language": {
      return (
        <PickLanguage
          onPicked={() => {
            languagePicked = true;
          }}
          onChosen={() => {
            setBefore({ at: afterLanguage });
            onLanguage();
          }}
        />
      );
    }
    case "not-now": {
      return (
        <NotNow
          closes={closes}
          onBack={toStart}
          onPick={(picked) => {
            void remind(picked);
          }}
          refusal={refusal}
          times={times}
        />
      );
    }
    case "reminded": {
      return <Reminded onStart={toStart} picked={before.picked} />;
    }
    case "role": {
      return research?.persona === undefined ? null : (
        <RoleBriefing
          onContinue={() => {
            ready("check");
          }}
          persona={research.persona}
        />
      );
    }
    case "check": {
      return (
        <SoundCheck
          onStart={() => {
            // The microphone is held: the interview starts, spoken.
            readying = null;
            setSound(true);
            update((was) => begun(was, Date.now(), "talk"));
          }}
          who={who}
        />
      );
    }
    case "start": {
      if (research !== null) {
        return (
          <research.screens.Consent
            expiresAt={research.expiresAt}
            recordingAvailable={research.recording?.available === true}
            recordingRequired={research.recordingRequired === true}
            asking={asking}
            refusal={refusal}
            onAgree={(record, training) => {
              void agree(record, training);
            }}
          />
        );
      }
      return (
        <Consent
          company={session.company}
          name={session.name}
          onAgree={() => {
            void agree();
          }}
          onNotNow={
            times.length === 0
              ? undefined
              : () => {
                  setRefusal(null);
                  setBefore({ at: "not-now" });
                }
          }
          refusal={refusal}
          who={who}
        />
      );
    }
    default: {
      return before satisfies never;
    }
  }
};

/** Why deleting or withdrawing didn't work, when it didn't. */
const Failed = ({ message }: { message: string | null }) => (
  <TopError>{message}</TopError>
);

/**
 * They pause: the clock stops with them, and what is away from here is not interview time. It moves
 * on only as far as the conversation went on (`clocked`): a time it was held is added once, as the
 * loop stops (`stopLoop`). One that is stopped already stands still: opening it paused saves nothing.
 */
const pauseNow = (): void => {
  update((was) => (was.person === "incomplete" ? was : leftFor(clocked(was))));
  keepNow(inLab());
};

/**
 * A press that goes back to talking: his voice may be heard from it, and the
 * microphone is asked for on it, as the browser allows it on a press and
 * the conversation opening a moment later doesn't wait for it.
 */
const pressedToTalk = (): void => {
  unlockAudio();
  // A research recording they agreed to runs from this press too (iOS Safari holds it back otherwise).
  interviewRecorder().prime();
  if (inLab() || progressNow().mode === "talk") {
    void reachMic();
  }
};

/** Back from the pause: all of it was time away. */
const carryOn = (): void => {
  const at = Date.now();
  update((was) => ({
    ...resumed(was),
    seenAt: at,
    awayMs: (was.awayMs ?? 0) + Math.max(0, at - (was.seenAt ?? at)),
  }));
  startVisit();
};

/** His thanks, once they agreed to the read-back; only that once the link's 7 days are over. */
const Thanks = ({
  name,
  readOnly,
  feedback,
  onFeedbackKept,
}: {
  name: string;
  readOnly: boolean;
  /**
   * What they wrote with their rating, as core keeps it: held by the page, so
   * it stands when they add something and agree again.
   */
  feedback: string | null;
  onFeedbackKept: (feedback: string | null) => void;
}) => {
  const { t } = useLingui();
  const { rating } = useProgress();
  const research = useResearch();
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Page>
      {problem === null ? null : (
        <TopError
          onClose={() => {
            // Put away: the same words, said again, show again.
            setProblem(null);
          }}
        >
          {problem}
        </TopError>
      )}
      <Closed
        feedback={feedback ?? undefined}
        name={name}
        readOnly={readOnly}
        onAdd={() => {
          // Back to talking on this press: his voice and the microphone are had from it.
          pressedToTalk();
          update(reopened);
          startVisit();
        }}
        onFeedback={async (words) => {
          // Each press is said anew: what it says next shows, though it says the same.
          setProblem(null);
          if (!isHeld()) {
            return false;
          }
          // Core takes their words only once it keeps the interview completed,
          // which the save of their agreeing may still be on its way to.
          const completed = await keptCompleted();
          if (!completed.ok) {
            // Refused for good, core's words say why; otherwise it can be tried again soon.
            setProblem(
              completed.refused ??
                t`Your interview isn’t saved yet, so your words weren’t sent. Try again in a moment.`
            );
            return false;
          }
          const answer = await giveFeedback(feedbackWords(words) ?? "");
          if (isRefused(answer)) {
            setProblem(answer.message);
            return false;
          }
          setProblem(null);
          onFeedbackKept(answer.feedback);
          return true;
        }}
        onRate={(given) => {
          update((was) => rated(was, given));
          keepNow();
        }}
        rating={rating}
      />
      {research?.renderResults?.()}
    </Page>
  );
};

/**
 * Stephen heard it isn't the person the link is for, said so and ended the
 * conversation: never an error, and nothing to try again; the one it is
 * for carries on by opening the link again.
 */
const NotThem = ({ name }: { name: string }) => {
  const { t } = useLingui();
  return (
    <Page>
      <Words
        line={t`Stephen stopped, because this conversation is meant for ${name}. What you typed or said here was removed. Are you ${name}? Then open the link again to carry on.`}
        live
        title={t`This conversation is for ${name}.`}
      />
    </Page>
  );
};

/**
 * How Stephen let them go in the conversation, when he did: it isn't the
 * person the link is for, or they stop for now (Ruben: "are you sure?",
 * then paused, to carry on whenever they like). Stopping for now stops
 * the clock as a pause does.
 */
const useGone = (): "notThem" | "stopped" | null => {
  const notThem = useNotThem();
  const stoppedForNow = useStoppedForNow();
  useEffect(() => {
    if (stoppedForNow) {
      pauseNow();
    }
  }, [stoppedForNow]);
  if (notThem) {
    return "notThem";
  }
  return stoppedForNow ? "stopped" : null;
};

/** He summed it up, and it wasn't agreed to yet: not back to add something, nor completed. */
const atEnd = (progress: InterviewProgress): boolean =>
  progress.told &&
  progress.phase === "readback" &&
  !progress.adding &&
  (progress.person === "progress" || progress.person === "incomplete");

/** The screen once Stephen let them go: not them, or stopped for now with the way to carry on. */
const Gone = ({
  how,
  name,
  closes,
}: {
  how: "notThem" | "stopped";
  name: string;
  closes: string;
}) => {
  const progress = useProgress();
  // The minutes left as they stopped: the clock stands still while they are away.
  // oxlint-disable-next-line react/hook-use-state -- read once, as they stopped
  const [minutesLeft] = useState(() =>
    Math.max(0, Math.ceil(secondsLeft(progress, Date.now()) / 60))
  );
  if (how === "notThem") {
    return <NotThem name={name} />;
  }
  // Something written down: they can end it here too, as agreed (a goodbye the page missed).
  const wrote = progress.facts.some(({ out }) => out !== true);
  return (
    <Paused
      closes={closes}
      minutesLeft={minutesLeft}
      onCarryOn={() => {
        pressedToTalk();
        carryOn();
      }}
      {...(wrote
        ? {
            onDone: () => {
              void doneNow();
            },
          }
        : {})}
    />
  );
};

/**
 * What stands once the interview is deleted, withdrawn from, over, or only
 * read now that the link's 7 days are over (also when they had gone back
 * in to add something); nothing while it is none of these.
 */
const endedAs = ({
  name,
  deleted,
  removingDeleted,
  withdrawn,
  removingWithdrawn,
  left,
  closes,
  closed,
  readOnly,
  feedback,
  onFeedbackKept,
}: {
  name: string;
  deleted: boolean;
  removingDeleted: boolean;
  withdrawn: boolean;
  removingWithdrawn: boolean;
  /** They stopped the recording a research interview needs (`ResearchRecording.ended`). */
  left: boolean;
  closes: string;
  closed: boolean;
  readOnly: boolean;
  feedback: string | null;
  onFeedbackKept: (feedback: string | null) => void;
}): ReactNode => {
  if (deleted) {
    return <Deleted removing={removingDeleted} />;
  }
  if (withdrawn) {
    return <Withdrawn readOnly={readOnly} removing={removingWithdrawn} />;
  }
  if (left) {
    return <LeftResearch readOnly={readOnly} until={closes} />;
  }
  if (closed) {
    return <Over />;
  }
  return readOnly ? (
    <Thanks
      feedback={feedback}
      name={name}
      onFeedbackKept={onFeedbackKept}
      readOnly
    />
  ) : null;
};

/** The minutes left, counted while they are in the conversation and it can go on. */
const useClock = (progress: InterviewProgress, talkingNow: boolean) => {
  // Only while a conversation is open and can go on: the rest isn't interview time (loop.ts
  // counts it as time away), and the minutes left stand still meanwhile.
  const { trouble, joined, summary } = useLoop();
  // Nor while his summary is on screen to read and answer.
  const asking = talkingNow && trouble === null && joined && summary === null;
  const now = useNow(asking);
  const left = secondsLeft(progress, now);
  useCountdownMarks(left, asking);
  return { left, timeUp: asking && left <= timeUpSecondsLeft };
};

/** The transcript goes with the conversation, beside the stage or in its place; Escape puts it away. */
const useTranscript = (running: boolean) => {
  // Open from the start where it has room beside the stage (the owner's ask, 2026-11-26); on a
  // narrow window it would take the stage's place, so there it waits to be asked for.
  const [transcript, setTranscript] = useState(
    () =>
      typeof window !== "undefined" && window.matchMedia(besideQuery).matches
  );
  const floating = transcript && running;
  const besideStage = useSyncExternalStore(
    onBeside,
    () => window.matchMedia(besideQuery).matches
  );
  useEffect(
    () =>
      floating
        ? onEscape(() => {
            setTranscript(false);
          })
        : undefined,
    [floating]
  );
  return {
    transcript,
    setTranscript,
    floating,
    alone: floating && !besideStage,
  };
};

/** The conversation; once its minutes are over he sums it up there too (`timeIsUp`). */
const Talking = ({
  guiding,
  transcript,
  alone,
  paused = false,
  onResume,
  onPause,
}: {
  /** The quick look round before the first question (guide.tsx). */
  guiding: boolean;
  transcript: boolean;
  alone: boolean;
  /** Paused where they were: his orb falls asleep in place, and the box is a button to go on. */
  paused?: boolean;
  onResume?: () => void;
  /** They press his orb: the conversation pauses where it is. */
  onPause?: () => void;
}) => (
  <Conversation
    alone={alone}
    guiding={guiding}
    onTalk={() => {
      void talkAgain();
    }}
    {...(onResume === undefined ? {} : { onResume })}
    {...(onPause === undefined ? {} : { onPause })}
    paused={paused}
    transcript={transcript}
  />
);

/**
 * Which screen the page is on; the header and the pose follow it. `paused`
 * is the conversation, asleep where it was; `research-pause` a screen of
 * its own, with the way to delete on it.
 */
type Stage =
  | { at: "ended"; as: ReactNode }
  | { at: "held"; by: ReactNode }
  | { at: "research-pause" }
  | { at: "gone"; how: "notThem" | "stopped" }
  | { at: "paused" }
  | { at: "thanks" }
  | { at: "talking" }
  | { at: "before" };

/** The first of the screens that holds, the most final first. */
const stageOf = ({
  ended,
  held,
  research,
  gone,
  stopped,
  progress,
}: {
  ended: ReactNode;
  held: ReactNode;
  research: Research | null;
  gone: ReturnType<typeof useGone>;
  stopped: boolean;
  progress: InterviewProgress;
}): Stage => {
  if (ended !== null) {
    return { at: "ended", as: ended };
  }
  if (held !== null) {
    return { at: "held", by: held };
  }
  if (
    research !== null &&
    gone !== "notThem" &&
    (stopped || gone === "stopped")
  ) {
    return { at: "research-pause" };
  }
  if (gone !== null) {
    return { at: "gone", how: gone };
  }
  if (stopped) {
    return { at: "paused" };
  }
  // Not started, or core doesn't hold that they agreed to take part, to
  // what this is as it says now: they read it, and agree, first.
  if (
    !progress.told ||
    progress.person === "invited" ||
    progress.person === "opened"
  ) {
    return { at: "before" };
  }
  return { at: progress.person === "completed" ? "thanks" : "talking" };
};

/** Every screen but the conversation stands on Stephen's field; the conversation keeps its own room. */
const poseOf = ({ at }: Stage): Pose | undefined =>
  at === "talking" || at === "paused" ? undefined : beside;

/**
 * The header's end: on a local stack the jump menu, then the page's own
 * actions, and while they talk the minutes left, at its far end.
 */
const HeaderEnd = ({
  actions,
  inTalk,
  left,
  running,
  onJumped,
}: {
  actions: ReactNode;
  /** They talk, or paused while talking: a research participant's role can be read again. */
  inTalk: boolean;
  /** Seconds left. */
  left: number;
  /** The conversation runs: the minutes count. */
  running: boolean;
  onJumped: () => void;
}) => {
  const research = useResearch();
  return (
    <>
      {research === null ? <DevJump onJumped={onJumped} /> : null}
      {research?.recording === undefined ? null : (
        <research.screens.RecordingSign recording={research.recording} />
      )}
      {inTalk && research?.persona !== undefined ? (
        <RoleAgain persona={research.persona} />
      ) : null}
      {actions}
      {running ? <Countdown left={left} /> : null}
    </>
  );
};

/**
 * Where the conversation stands: once, before anything is said, the quick
 * look round first (guide.tsx), which the minutes and the conversation
 * wait for.
 */
const useTalkingAt = (progress: InterviewProgress, talking: boolean) => {
  const guided = useGuided();
  const guiding = talking && !guided && progress.lines.length === 0;
  return { guiding, asking: talking && !guiding };
};

/**
 * Whether the link still takes what they say: not withdrawn from, not over,
 * and not past its 7 days, after which it only reads (core refuses the
 * rest), so no talking, adding or deleting is offered.
 */
const stillTakes = (session: InterviewSession, withdrawn: boolean): boolean =>
  !(withdrawn || session.closed || session.readOnly);

/** Whether they are in the conversation now: not held (paused, or it ended), and the link takes it. */
const inTalkNow = (
  progress: InterviewProgress,
  held: boolean,
  takes: boolean
): boolean => inConversation(progress) && !held && takes;

/**
 * Whether the browser still holds sound back on this page: nothing on it was
 * pressed yet, as when the link is opened again on an interview under way.
 * His voice then played to nobody until they paused and carried on (Ruben,
 * 2026-12-04), so it opens paused instead, and their press to go on is what
 * lets him be heard.
 */
const soundHeldBack = (): boolean =>
  "userActivation" in navigator && !navigator.userActivation.hasBeenActive;

/**
 * Research always resumes on Continue. Opening the link counted as a press,
 * but the asynchronous claim finished before the recorder could be primed.
 * Employee interviews wait only if the browser still holds sound back.
 * Not at its end: that opens on its own paused screen (`pausedAtEnd`), whose press lets him be heard.
 */
const opensPaused = (progress: InterviewProgress): boolean =>
  inConversation(progress) &&
  !atEnd(progress) &&
  (inLab() || (progress.mode !== "type" && soundHeldBack()));

/** Whether the link takes what they say on this page: still taking part, and not deleted or deleting. */
const linkTakes = (
  session: InterviewSession,
  withdrawn: boolean,
  tookPart: boolean,
  deleted: "no" | "deleting" | "yes"
): boolean => stillTakes(session, withdrawn || tookPart) && deleted === "no";

/** They stopped the recording this research interview needs: their taking part is over. */
const tookPartUntilStopped = (research: Research | null): boolean =>
  research?.recording?.ended === true;

/**
 * An interview that needs recording never goes on unrecorded: while it
 * doesn't record, the screen that says so and lets them try again, in
 * place of the conversation, whose clock stops as on a pause. Trying again
 * carries on from it. `held` is null while nothing holds it; `talking`,
 * whether they are in the conversation now, all of it counted.
 */
const useHeldForRecording = (
  pendingHold: ReturnType<typeof recordingHold>,
  stopped: boolean,
  deleting: boolean,
  progress: InterviewProgress,
  inTalkUnheld: boolean
): { held: ReactNode; talking: boolean } => {
  const research = useResearch();
  const recording = research?.recording;
  // A saved readback or addition can be confirmed without another call.
  // Never bypass an upload failure for a clip we still need to save.
  const finishOnly =
    (pendingHold === "unrecorded" ||
      (pendingHold === "full" && research?.recordingFull === true)) &&
    ((stopped && progress.adding) ||
      (atEnd(progress) && progress.facts.some(({ out }) => out !== true)));
  const hold =
    finishOnly || deleting || progress.person === "completed"
      ? null
      : pendingHold;
  useEffect(() => {
    if (hold !== null && inTalkUnheld) {
      pauseNow();
    }
  }, [hold, inTalkUnheld]);
  if (hold === null || !research || recording === undefined) {
    return { held: null, talking: !finishOnly && inTalkUnheld };
  }
  const held = (
    <research.screens.RecordingHeld
      hold={hold}
      onRetry={() => {
        // Held on its way, the conversation goes on from this press, as from a pause.
        if (inTalkUnheld) {
          pressedToTalk();
          carryOn();
        }
      }}
      recording={recording}
    />
  );
  return { held, talking: false };
};

/** Pausing keeps the same interview, including clips still uploading. */
const Disconnecting = () => {
  const { t } = useLingui();
  return (
    <Words
      live
      title={t`Disconnecting… Your microphone may still be on. Wait before speaking.`}
    />
  );
};

/** A deletion can finish on the server while the SDK is still releasing its microphone. */
export const AfterVoiceStops = ({
  children,
}: {
  children: ReactNode;
}): ReactNode =>
  useVoiceConnecting() ? (
    <Page>
      <Disconnecting />
    </Page>
  ) : (
    children
  );

const ResearchPause = ({
  onContinue,
  onFinish,
  onDelete,
  canDelete,
  stoppedByVoice,
}: {
  onContinue: () => void;
  onFinish: () => Promise<void>;
  onDelete: () => void;
  canDelete: boolean;
  stoppedByVoice: boolean;
}) => {
  const progress = useProgress();
  const { t } = useLingui();
  const next = useNextCall();
  const research = useResearch();
  // Adding to an interview from before takes an agreement of its own, asked on his thanks (closed.tsx).
  const mayGoOn =
    next !== "ended" && next !== "failed" && research?.agreeToAdd === undefined;
  const connecting = useVoiceConnecting();
  // A manual pause during the last readback must offer the same finish as a reload.
  const canFinish =
    (next === "ended" && progress.adding) ||
    ((stoppedByVoice || (next === "ended" && atEnd(progress))) &&
      progress.facts.some(({ out }) => out !== true));
  const save = useSaveState();
  const saving =
    next === "waiting" || save.state === "saving" || save.state === "retrying";
  const line = () => {
    if (next === "ended") {
      return t`This interview can’t be resumed. You can still delete it.`;
    }
    if (next === "failed") {
      return t`Your interview has changed. Reload the page to continue.`;
    }
    return saving
      ? t`Saving your interview. Keep this page open for a moment.`
      : t`Pausing keeps your transcript and any recorded audio. Continue now or reopen your private link later in this browser.`;
  };
  return (
    <Page>
      <SaveTrouble />
      {connecting ? (
        <Disconnecting />
      ) : (
        <Words live title={t`Interview paused`} line={line()} />
      )}
      <Actions>
        {mayGoOn ? (
          <Button
            disabled={connecting || next === "waiting"}
            onClick={onContinue}
            size="lg"
          >{t`Continue`}</Button>
        ) : null}
        {canFinish ? (
          <Button
            disabled={connecting || next === "waiting"}
            onClick={() => {
              void onFinish();
            }}
            size="lg"
            variant="outline"
          >{t`I’m done`}</Button>
        ) : null}
        {canDelete ? <DeleteInterview inline onDelete={onDelete} /> : null}
      </Actions>
    </Page>
  );
};

/** During a research call Pause is the only exit. Delete is on the paused screen. */
const InterviewActions = ({
  talking,
  transcript,
  onTranscript,
  onPause,
  onDelete,
  canDelete,
  paused,
  onWithdraw,
}: {
  talking: boolean;
  transcript: boolean;
  onTranscript: () => void;
  onPause: () => void;
  onDelete: () => void;
  canDelete: boolean;
  /** On the paused screen of a research interview. */
  paused: boolean;
  onWithdraw: (() => void) | undefined;
}) => {
  const research = useResearch();
  return (
    <>
      {talking ? (
        <TalkActions onTranscript={onTranscript} transcript={transcript} />
      ) : null}
      {research !== null && talking ? (
        <research.screens.PauseInterview onPause={onPause} />
      ) : null}
      {research !== null && canDelete && !talking ? (
        <research.screens.Privacy />
      ) : null}
      {canDelete && !paused && !(research !== null && talking) ? (
        <DeleteInterview onDelete={onDelete} onWithdraw={onWithdraw} />
      ) : null}
    </>
  );
};

/** The interview on the link, held on this device. */
export const InterviewPage = ({ session }: { session: InterviewSession }) => {
  const progress = useProgress();
  const research = useResearch();
  const gone = useGone();
  const hold = recordingHold(research, useRecordingStatus(), progress.told);
  // Opening paused is a pause like one pressed: the clock stops from now, so Continue counts only the wait.
  const [stopped, setStopped] = useState(() => {
    const paused = opensPaused(progress);
    if (paused && hold === null) {
      pauseNow();
    }
    return paused;
  });
  // The participant may have paused while a rejected addition was in flight.
  // Restoring a completed interview also restores the results screen.
  useEffect(
    () =>
      onTaken(() => {
        if (progressNow().person === "completed") {
          setStopped(false);
          startVisit();
        }
      }),
    []
  );
  // Until the language is picked on this visit (a new one remounts the page, so it lives outside it).
  const [picking, setPicking] = useState(() => !languagePicked);
  // A research participant's yes, as core keeps it before anything is said: given on an earlier
  // visit, or on this one, also before a new language remounted the page (`readying`).
  const [agreed, setAgreed] = useState(
    () => research?.participating === true || readying !== null
  );
  const { deleted, removingDeleted, deleteFailed, remove } = useDeleting();
  const { withdrawn, erased, removing, withdrawFailed, withdraw } =
    useWithdrawing(session);
  // What they wrote with their rating, as core keeps it: here, not on his
  // thanks, which goes while they add something and comes again after.
  const [feedback, setFeedback] = useState(session.feedback);
  const closes =
    research === null
      ? formatDay(session.closes)
      : formatDateTime(research.expiresAt);
  const { readOnly } = session;
  const tookPart = tookPartUntilStopped(research);
  const { held, talking } = useHeldForRecording(
    hold,
    stopped,
    deleted !== "no",
    progress,
    inTalkNow(
      progress,
      stopped || gone !== null,
      linkTakes(session, withdrawn, tookPart, deleted)
    )
  );
  const { guiding, asking } = useTalkingAt(progress, talking);
  const { left, timeUp } = useClock(progress, asking);

  useWordsOnScreen();
  // He says goodbye by the name they are greeted by.
  // Known before the first screen draws, so the guide greets them by name from its first word
  // (it said "Hey," without one, as this ran only after the screen was drawn).
  // oxlint-disable-next-line react/hook-use-state -- set once, before anything under it draws
  useState(() => {
    setVoiceOnly(research !== null);
    setLoopName(session.name, session.kind === "lead");
    setLoopCompany(session.company);
    // Summed up but never agreed to (it broke off at his goodbye): it opens paused, with "I'm done".
    if (atEnd(progress)) {
      pausedAtEnd();
    }
    return true;
  });
  useEffect(() => {
    setLoopName(session.name, session.kind === "lead");
    setLoopCompany(session.company);
  }, [session.name, session.kind, session.company]);
  // The conversation runs while it is on screen; a moment after, so a screen that only flashes by asks nothing.
  const running = talking && !guiding;
  // The minutes are nearly over (`timeUpSecondsLeft`), with time for his summary: he finishes his
  // point and sums it up, in the conversation.
  useEffect(() => {
    if (timeUp) {
      timeIsUp();
    }
  }, [timeUp]);
  useEffect(() => (running ? runLoop() : undefined), [running]);
  // The header's tools for talking are there from the guide on, which tells about them.
  const talkTools = running || guiding;
  // Paused, the transcript stays as it was, where it was: only his orb falls asleep.
  const inTalk = talkTools || stopped;
  const { transcript, setTranscript, floating, alone } = useTranscript(inTalk);
  const canDelete =
    deleted !== "yes" &&
    deletable(progress, session, withdrawn, research && { agreed });

  const pause = () => {
    pauseNow();
    setStopped(true);
  };
  const resume = () => {
    pressedToTalk();
    carryOn();
    setStopped(false);
  };
  const deleteAll = () => {
    void remove();
  };
  const ended = endedAs({
    name: session.name,
    deleted: deleted === "yes" || erased,
    removingDeleted,
    withdrawn,
    removingWithdrawn: removing,
    left: tookPart,
    closes,
    closed: session.closed,
    readOnly,
    feedback,
    onFeedbackKept: setFeedback,
  });
  const stage = stageOf({ ended, held, research, gone, stopped, progress });
  const screen = (): ReactNode => {
    switch (stage.at) {
      case "ended": {
        return <AfterVoiceStops>{stage.as}</AfterVoiceStops>;
      }
      case "held": {
        return stage.by;
      }
      case "research-pause": {
        return (
          <ResearchPause
            onContinue={resume}
            onFinish={async () => {
              await doneNow();
              if (progressNow().person === "completed") {
                setStopped(false);
              }
            }}
            onDelete={deleteAll}
            canDelete={canDelete}
            stoppedByVoice={gone === "stopped"}
          />
        );
      }
      case "gone": {
        return <Gone closes={closes} how={stage.how} name={session.name} />;
      }
      case "paused": {
        // Paused where they were, on the same stage: his orb falls asleep, and the box is a button to go on.
        return (
          <Talking
            alone={alone}
            guiding={false}
            onResume={resume}
            paused
            transcript={floating}
          />
        );
      }
      case "thanks": {
        return (
          <Thanks
            feedback={feedback}
            name={session.name}
            onFeedbackKept={setFeedback}
            readOnly={false}
          />
        );
      }
      case "talking": {
        return (
          <Talking
            alone={alone}
            guiding={guiding}
            onPause={pause}
            transcript={floating}
          />
        );
      }
      case "before": {
        return (
          <BeforeTalk
            closes={closes}
            onAgreed={() => {
              setAgreed(true);
            }}
            onLanguage={() => {
              setPicking(false);
            }}
            session={session}
          />
        );
      }
      default: {
        return stage satisfies never;
      }
    }
  };
  // On the screen where the language is picked, the header doesn't offer one yet (Ruben).
  const choosing = picking && stage.at === "before";

  return (
    <Frame
      startOver={research === null}
      language={!choosing}
      actions={
        <HeaderEnd
          actions={
            <InterviewActions
              talking={talkTools}
              transcript={transcript}
              onTranscript={() => {
                setTranscript(!transcript);
              }}
              onPause={pause}
              onDelete={deleteAll}
              canDelete={canDelete}
              paused={stage.at === "research-pause"}
              onWithdraw={withdrawOffered(withdrawn, progress.told, withdraw)}
            />
          }
          inTalk={inTalk}
          left={left}
          running={running}
          onJumped={() => {
            setStopped(false);
          }}
        />
      }
      pose={poseOf(stage)}
    >
      {screen()}
      <Failed message={deleteFailed ?? withdrawFailed} />
    </Frame>
  );
};
