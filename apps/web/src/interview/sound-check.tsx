import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { Meter } from "@grasp-os/ui/components/progress";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, MicIcon, VolumeIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { Actions } from "./band.tsx";
import { Page, Words } from "./calm.tsx";
import {
  micLevel,
  micProblem,
  micStream,
  reachMic,
  watchLevel,
} from "./mic.ts";
import type { MicProblem } from "./mic.ts";
import { primeRecording } from "./research-audio.ts";
import { playTestSound, unlockAudio } from "./speech.ts";
import { useMicHelp } from "./words.ts";

// Before a research interview's first word, which is spoken only: a short check on this device
// that the microphone hears them, its level moving as they talk, and that their speakers play.
// Nothing leaves the browser here. The microphone it gets stays held for the conversation, so
// the browser doesn't ask twice.

const styles = stylex.create({
  checks: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    textAlign: "start",
  },
  body: { display: "flex", flexDirection: "column", gap: space["3"] },
  button: { alignSelf: "flex-start" },
});

/** Where the microphone stands: not asked for yet, asked for, heard, or why it can't be had. */
type MicState = "idle" | "asking" | "on" | MicProblem;

/** The microphone: asked for on a press, its level shown while held, and what to do when refused. */
const useMicCheck = () => {
  const [mic, setMic] = useState<MicState>(() =>
    micStream() === null ? "idle" : "on"
  );
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState(false);
  useEffect(
    () =>
      mic === "on"
        ? watchLevel(({ speaks }) => {
            // In steps of 5%, so the bar moves with their voice without drawing on every tick.
            setLevel(Math.round(micLevel() * 20) * 5);
            if (speaks) {
              setHeard(true);
            }
          })
        : undefined,
    [mic]
  );
  const asking = useRef(false);
  /** Whether the microphone is held now, asking for it if it isn't. */
  const reach = async (): Promise<boolean> => {
    if (mic === "on") {
      return true;
    }
    if (asking.current) {
      return false;
    }
    asking.current = true;
    setMic("asking");
    const got = await reachMic();
    asking.current = false;
    setMic(got ? "on" : (micProblem() ?? "blocked"));
    return got;
  };
  return { mic, level, heard, reach };
};

/** What the microphone's card says now. */
const useMicStatus = (mic: MicState, heard: boolean): string => {
  const { t } = useLingui();
  const help = useMicHelp();
  if (mic === "idle") {
    return t`Press Test microphone and allow it when your browser asks.`;
  }
  if (mic === "asking") {
    return t`Waiting for your browser…`;
  }
  if (mic !== "on") {
    return help[mic];
  }
  return heard
    ? t`Your microphone works.`
    : t`Say something. The bar moves when your microphone hears you.`;
};

export const SoundCheck = ({
  who,
  onStart,
}: {
  /** The interviewer's name. */
  who: string;
  /** The microphone is held: the interview starts. */
  onStart: () => void;
}) => {
  const { t } = useLingui();
  const { mic, level, heard, reach } = useMicCheck();
  const status = useMicStatus(mic, heard);
  const [played, setPlayed] = useState(false);
  return (
    <Page wide>
      <Words
        title={t`Check your sound`}
        line={t`The interview is spoken. Make sure ${who} can hear you and you can hear ${who}. Headphones and a quiet room work best.`}
      />
      <div {...stylex.props(styles.checks)}>
        <Card>
          <CardHeader>
            <CardTitle level={2}>{t`Microphone`}</CardTitle>
          </CardHeader>
          <CardContent>
            <div {...stylex.props(styles.body)}>
              <Meter
                aria-label={t`Microphone level`}
                value={mic === "on" ? level : 0}
                variant={heard ? "success" : "default"}
              />
              <output>
                <Text>{status}</Text>
              </output>
              {mic === "on" ? null : (
                <Button
                  disabled={mic === "asking"}
                  onClick={() => {
                    void reach();
                  }}
                  style={styles.button}
                  variant="outline"
                >
                  <Icon icon={MicIcon} />
                  {mic === "idle" || mic === "asking"
                    ? t`Test microphone`
                    : t`Try again`}
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle level={2}>{t`Speakers`}</CardTitle>
          </CardHeader>
          <CardContent>
            <div {...stylex.props(styles.body)}>
              <output>
                <Text>
                  {played
                    ? t`Didn’t hear two notes? Turn up the volume, or check which speakers or headphones your device uses.`
                    : t`Play a short sound to check you can hear the interview.`}
                </Text>
              </output>
              <Button
                onClick={() => {
                  playTestSound();
                  setPlayed(true);
                }}
                style={styles.button}
                variant="outline"
              >
                <Icon icon={VolumeIcon} />
                {played ? t`Play again` : t`Play test sound`}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
      <Actions>
        <Button
          disabled={mic === "asking"}
          onClick={() => {
            // His voice may be heard from this press, as the browser allows it only in answer to one;
            // so may a recording they agreed to run, which iOS Safari otherwise holds back.
            unlockAudio();
            primeRecording();
            // Starting asks for the microphone too, when it wasn't tested: spoken only, it starts once held.
            void (async () => {
              if (await reach()) {
                onStart();
              }
            })();
          }}
          size="lg"
        >
          {t`Start interview`}
        </Button>
      </Actions>
    </Page>
  );
};
