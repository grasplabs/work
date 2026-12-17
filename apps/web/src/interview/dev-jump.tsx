import { devVoiceBudgetPath } from "@grasp-os/shared/dev-reset";
import type {
  InterviewFact,
  InterviewLine,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";
import type {
  InterviewPhase,
  InterviewWants,
} from "@grasp-os/shared/interview-turn";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Icon, WrenchIcon } from "@grasp-os/ui/lib/icons";
import { i18n } from "@lingui/core";
import { Fragment } from "react";

import { isRefused, participate } from "./api.ts";
import { tool } from "./frame.tsx";
import { forgetGuided } from "./guide.tsx";
import { isHeld, keepNow, progressNow, update } from "./kept.ts";
import { startLoop, stopLoop } from "./loop.ts";
import { begun, freshProgress } from "./progress.ts";
import { WelcomeSwitch } from "./welcome-switch.tsx";

// On a local stack only (`vp run dev`): a way through the interview for
// whoever works on it, so every part can be seen without talking through
// the ones before it. A menu in the interview's header jumps to the
// language cards, to the start,
// to any phase of the conversation (with what was said before it filled
// in), to his summary (the conversation opens and he sums it up at once,
// loop.ts `startLoop`), or to the end, his thanks; the same as an
// address, `/interviews?jump=steps`, read once as the page opens.
// What it sets is kept in core as any change is, so a reload stays where
// it jumped. A build for anywhere else has none of it: Vite leaves the
// menu and everything here out. Its words are a developer's, in English,
// and not in the catalogs.

/** Where the menu jumps: the language, the start, the guide, a phase, his summary, or done. */
export const jumps = [
  "language",
  "start",
  "guide",
  "you",
  "anchor",
  "story",
  "steps",
  "exceptions",
  "numbers",
  "result",
  "readback",
  "done",
] as const;
export type Jump = (typeof jumps)[number];

/** Before they agreed: nothing is said yet, and core isn't told they take part. */
const isFresh = (jump: Jump): jump is "language" | "start" =>
  jump === "language" || jump === "start";

const jumpNames: Record<Jump, string> = {
  language: "Start over (the language cards)",
  start: "The welcome (the consent screen)",
  guide: "The quick guide (after the yes)",
  you: "You: their role",
  anchor: "Anchor: one piece of work",
  story: "Story: the last time",
  steps: "Steps",
  exceptions: "Exceptions",
  numbers: "Numbers",
  result: "Result",
  readback: "Summary: he sums it up",
  done: "Done: his thanks",
};

/** The conversation, a phase at a time: his question, and what was said. */
const said: { phase: InterviewPhase; lines: [string, string] }[] = [
  {
    phase: "open",
    lines: [
      "Hi Noor, I'm Stephen. Twenty minutes about how your work runs. Ready?",
      "Yes, let's go.",
    ],
  },
  {
    phase: "you",
    lines: [
      "What do you do at Acme, in a sentence?",
      "I run accounts payable, so every supplier invoice goes through me.",
    ],
  },
  {
    phase: "anchor",
    lines: [
      "Which piece of that takes most of your week?",
      "Matching invoices to purchase orders before they get paid.",
    ],
  },
  {
    phase: "story",
    lines: [
      "Take me to the last time you did that. Where did it start?",
      "Yesterday a PDF came into the AP inbox from our packaging supplier.",
    ],
  },
  {
    phase: "steps",
    lines: [
      "And then what did you do with it?",
      "I book it in Exact, look up the PO, and check the amounts line by line.",
    ],
  },
  {
    phase: "exceptions",
    lines: [
      "What happens when it doesn't match?",
      "I email the buyer and it waits, sometimes a week, in an Excel sheet I keep.",
    ],
  },
  {
    phase: "numbers",
    lines: [
      "How many of those come in, roughly?",
      "About 400 invoices a month, and maybe one in ten doesn't match.",
    ],
  },
  {
    phase: "result",
    lines: [
      "When is one done, for you?",
      "When it's approved and in the Friday payment run.",
    ],
  },
];

/** The same in Dutch, for an interview held in Dutch: his lines and theirs, and how he reads back what he noted. */
const inDutch: {
  lines: Partial<Record<InterviewPhase, [string, string]>>;
  noted: Record<string, string>;
} = {
  lines: {
    open: [
      "Hoi Noor, ik ben Stephen. Twintig minuten over hoe je werk loopt. Klaar?",
      "Ja, laten we beginnen.",
    ],
    you: [
      "Wat doe je bij Acme, in één zin?",
      "Ik doe de crediteurenadministratie, dus elke leveranciersfactuur gaat via mij.",
    ],
    anchor: [
      "Welk deel daarvan kost je de meeste tijd in een week?",
      "Facturen matchen met inkooporders voordat ze betaald worden.",
    ],
    story: [
      "Neem me mee naar de laatste keer. Waar begon het?",
      "Gisteren kwam er een pdf binnen in de crediteureninbox van onze verpakkingsleverancier.",
    ],
    steps: [
      "En wat deed je er toen mee?",
      "Ik boek hem in Exact, zoek de inkooporder op en check de bedragen regel voor regel.",
    ],
    exceptions: [
      "Wat gebeurt er als het niet klopt?",
      "Dan mail ik de inkoper en blijft hij liggen, soms een week, in een Excel-sheet die ik bijhoud.",
    ],
    numbers: [
      "Hoeveel komen er ongeveer binnen?",
      "Zo'n 400 facturen per maand, en misschien één op de tien klopt niet.",
    ],
    result: [
      "Wanneer is er één klaar, voor jou?",
      "Als hij goedgekeurd is en in de betaalrun van vrijdag zit.",
    ],
  },
  noted: {
    f1: "Je doet de crediteurenadministratie.",
    f2: "Facturen komen als pdf binnen in de crediteureninbox in Outlook.",
    f3: "Je boekt elke factuur in Exact.",
    f4: "Je checkt de bedragen regel voor regel tegen de inkooporder.",
    f5: "Klopt het niet, dan stuur je de inkoper een bericht in Teams.",
    f6: "Openstaande verschillen wachten in een Excel-sheet die je bijhoudt.",
    f7: "Zo'n 400 facturen per maand, één op de tien wijkt af.",
    f8: "Klaar is goedgekeurd en in de betaalrun van vrijdag.",
  },
};

/** Whether the page is in Dutch: the sample is then too. */
const dutchNow = (): boolean => i18n.locale.startsWith("nl");

/** What he wrote down from it, in the order it was said. */
const noted: (Omit<InterviewFact, "record"> & { phase: InterviewPhase })[] = [
  {
    id: "f1",
    phase: "you",
    tag: "step",
    text: "You run accounts payable.",
  },
  {
    id: "f2",
    phase: "story",
    tag: "step",
    text: "Invoices arrive as PDFs in the AP inbox in Outlook.",
  },
  {
    id: "f3",
    phase: "steps",
    tag: "system",
    text: "You book each invoice in Exact.",
  },
  {
    id: "f4",
    phase: "steps",
    tag: "step",
    text: "You check the amounts against the PO line by line.",
  },
  {
    id: "f5",
    phase: "exceptions",
    tag: "handoff",
    text: "When it doesn't match, you message the buyer in Teams.",
  },
  {
    id: "f6",
    phase: "exceptions",
    tag: "workaround",
    text: "Open mismatches wait in an Excel sheet you keep.",
  },
  {
    id: "f7",
    phase: "numbers",
    tag: "number",
    text: "About 400 invoices a month, one in ten off.",
  },
  {
    id: "f8",
    phase: "result",
    tag: "done",
    text: "Done is approved and in the Friday payment run.",
  },
];

/** Every phase before `phase`, in order. */
const phasesBefore = (phase: InterviewPhase): Set<InterviewPhase> => {
  const at = said.findIndex((part) => part.phase === phase);
  return new Set(
    (at === -1 ? said : said.slice(0, at)).map((part) => part.phase)
  );
};

/** About two minutes a phase: the countdown shows what is left of twenty. */
const minutesPerPhase = 2;

/** What he waits for at the end: his summary, then nothing more. */
const wantsAt: Partial<Record<Jump, InterviewWants>> = {
  readback: "readback",
  done: "end",
};

/** The interview as it stands at `jump`: what was said before it, and where it is. */
const progressAt = (
  jump: Exclude<Jump, "language" | "start" | "guide">,
  was: InterviewProgress
): InterviewProgress => {
  const ended = jump === "readback" || jump === "done";
  const phase: InterviewPhase = ended ? "readback" : jump;
  const before = phasesBefore(phase);
  const dutch = dutchNow();
  const lines: InterviewLine[] = said.flatMap((sample) => {
    const part = {
      phase: sample.phase,
      lines: (dutch ? inDutch.lines[sample.phase] : undefined) ?? sample.lines,
    };
    if (before.has(part.phase)) {
      return [
        { from: "stephen" as const, text: part.lines[0] },
        { from: "person" as const, text: part.lines[1] },
      ];
    }
    // The phase jumped to: his question, waiting for their answer.
    return part.phase === phase
      ? [{ from: "stephen" as const, text: part.lines[0] }]
      : [];
  });
  const facts: InterviewFact[] = noted
    .filter((fact) => before.has(fact.phase))
    .map(({ phase: _phase, ...fact }) => ({
      ...fact,
      // As he reads it back, in their language; the record keeps English.
      text: (dutch ? inDutch.noted[fact.id] : undefined) ?? fact.text,
      record: fact.text,
      ...(jump === "done" ? { agreed: true as const } : {}),
    }));
  const now = Date.now();
  const startedAt = now - before.size * minutesPerPhase * 60_000;
  return {
    ...freshProgress,
    interviewer: was.interviewer,
    person: jump === "done" ? "completed" : "progress",
    told: true,
    mode: was.mode ?? "type",
    lines,
    facts,
    phase,
    wants: wantsAt[jump] ?? "answer",
    startedAt,
    seenAt: now,
    awayMs: 0,
    confirmed: jump === "done" ? facts.length : 0,
  };
};

/** The interview as it stands after jumping to `jump` from `was`. */
const jumpedTo = (jump: Jump, was: InterviewProgress): InterviewProgress => {
  const fresh = { ...freshProgress, interviewer: was.interviewer };
  if (isFresh(jump)) {
    return fresh;
  }
  // Just agreed, nothing said yet: the guide comes first.
  return jump === "guide"
    ? begun(fresh, Date.now(), "talk")
    : progressAt(jump, was);
};

/**
 * Jumps the interview to `jump`, kept in core as any change
 * is; core is told they take part first, so what it keeps isn't refused.
 */
const jumpTo = async (
  jump: Jump,
  onJumped?: (jump: Jump) => void
): Promise<void> => {
  if (!isHeld()) {
    return;
  }
  if (!isFresh(jump)) {
    const answer = await participate();
    if (isRefused(answer)) {
      console.warn(`Jumping in the interview: ${answer.message}`);
    }
  }
  // The conversation goes on from where it jumped, not from where it was.
  stopLoop({ keep: false });
  const was = progressNow();
  if (isFresh(jump) || jump === "guide") {
    forgetGuided();
  }
  update(() => jumpedTo(jump, was));
  keepNow();
  onJumped?.(jump);
  if (!isFresh(jump) && jump !== "guide" && jump !== "done") {
    // Started again where it now stands; the page starts it too when it
    // wasn't on screen, and the second start does nothing.
    window.setTimeout(startLoop, 120);
  }
};

const isJump = (value: string | null): value is Jump =>
  jumps.some((jump) => jump === value);

/** Today's seconds of voice given back on the local stack, so the live interview can be tried again. */
const giveVoiceBack = async (): Promise<void> => {
  const response = await fetch(devVoiceBudgetPath, { method: "POST" });
  console.info(
    "[interview] dev: voice budget",
    response.ok ? "given back" : `not given back (${response.status})`
  );
};

/**
 * `?jump=` in the address, applied as the interview opens, before the page
 * and its conversation start (route.tsx): nothing runs yet that could
 * talk over it, whatever the microphone does. Taken out of the address
 * after, so a reload carries on from there.
 */
export const jumpOnOpen = async (): Promise<void> => {
  if (!import.meta.env.DEV) {
    return;
  }
  const url = new URL(window.location.href);
  const asked = url.searchParams.get("jump");
  if (!isJump(asked)) {
    return;
  }
  url.searchParams.delete("jump");
  window.history.replaceState(window.history.state, "", url);
  if (!isFresh(asked)) {
    const answer = await participate();
    if (isRefused(answer)) {
      console.warn(`Jumping in the interview: ${answer.message}`);
    }
  }
  const was = progressNow();
  if (isFresh(asked) || asked === "guide") {
    forgetGuided();
  }
  update(() => jumpedTo(asked, was));
  keepNow();
};

const label = "Jump through the interview (local only)";

const Menu = ({ onJumped }: { onJumped: (jump: Jump) => void }) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button aria-label={label} size={tool.button} variant="ghost">
        <Icon icon={WrenchIcon} />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuGroup>
        <DropdownMenuLabel>Jump to (local only)</DropdownMenuLabel>
        {jumps.map((jump) => (
          <Fragment key={jump}>
            {jump === "you" || jump === "readback" ? (
              <DropdownMenuSeparator />
            ) : null}
            <DropdownMenuItem
              onSelect={() => {
                void jumpTo(jump, onJumped);
              }}
            >
              {jumpNames[jump]}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onSelect={() => {
          void giveVoiceBack();
        }}
      >
        Give today&apos;s voice back (budget)
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
);

/** The jump menu in the interview's header, on the welcome with its directions: on a local stack only. */
export const DevJump = ({
  welcome,
  onJumped,
}: {
  welcome: boolean;
  onJumped: (jump: Jump) => void;
}) =>
  import.meta.env.DEV ? (
    <>
      {welcome ? <WelcomeSwitch /> : null}
      <Menu onJumped={onJumped} />
    </>
  ) : null;
