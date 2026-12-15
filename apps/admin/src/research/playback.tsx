/**
 * Plays an interview's recording for staff quality review: its clips one
 * after another as one recording, with play and pause, a place to seek to
 * and the time. Each clip is read from Research only when it is about to
 * play (`requestLab`, no address), at most one ahead of the one playing,
 * and held only as a blob in this page: a clip behind it, and every clip
 * once the player goes, is let go. Nothing is cached, saved or offered
 * for download.
 */
import type {
  LabCommand,
  LabRecordingClip,
  LabResult,
} from "@grasp-os/shared/interview-lab";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@grasp-os/ui/components/accordion";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Slider } from "@grasp-os/ui/components/slider";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import {
  GoBackward10Icon,
  GoForward10Icon,
  Icon,
  PauseIcon,
  PlayIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState, useSyncExternalStore } from "react";

import { requestLab } from "./manage.ts";
import { clock, leadMs, locate, wavOf } from "./recording.ts";
import type { LineMark, Session } from "./recording.ts";

/** One clip's audio, or why there is none. */
export type ClipRead = { wav: Blob } | { error: string };
export type ReadClip = (clip: LabRecordingClip) => Promise<ClipRead>;

const unplayable = "Couldn’t play this clip. Try again.";

/** How the admin asks Research: `requestLab`. */
export type AskResearch = (command: LabCommand) => Promise<LabResult>;

/** Reads one clip of an interview from Research. */
export const readFromResearch =
  (interview: string, ask: AskResearch = requestLab): ReadClip =>
  async (clip) => {
    const result = await ask({
      action: "audio",
      id: interview,
      clip: clip.id,
    });
    if (result.type === "error") {
      return { error: result.message };
    }
    const wav = result.type === "audio" ? wavOf(result.base64) : null;
    return wav === null ? { error: unplayable } : { wav };
  };

export interface PlayerState {
  /** Whether it plays, or waits for a clip to play. */
  playing: boolean;
  /** Waiting for the clip that plays next. */
  loading: boolean;
  /** The place in the recording, in ms. */
  position: number;
  error: string | null;
}

/**
 * The player behind the controls. One audio element, the clip that plays
 * on it and at most the one after it: each read one at a time, and only
 * while playing. `release` lets every clip go and stops; the player can
 * play again after it.
 */
export class RecordingPlayback {
  readonly #session: Session;
  readonly #read: ReadClip;
  #audio: HTMLAudioElement | null = null;
  readonly #urls = new Map<number, string>();
  /** The clip that plays, or is to play once read. */
  #current = 0;
  /** Where in `#current` to start once it is on the element, in ms. */
  #offset = 0;
  /** The clip on the element, or -1. */
  #attached = -1;
  #wanted = false;
  #reading = false;
  /** A clip ahead that failed to read: read again only once it is current. */
  #missed = -1;
  /** Counts releases, so a read that answers after one is dropped. */
  #generation = 0;
  #state: PlayerState = {
    playing: false,
    loading: false,
    position: 0,
    error: null,
  };
  readonly #listeners = new Set<() => void>();

  constructor(session: Session, read: ReadClip) {
    this.#session = session;
    this.#read = read;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  snapshot = (): PlayerState => this.#state;

  toggle = (): void => {
    if (this.#wanted) {
      this.pause();
    } else {
      this.play();
    }
  };

  play = (): void => {
    if (this.#session.clips.length === 0) {
      return;
    }
    if (this.#state.position >= this.#session.total) {
      this.#moveTo(0);
    }
    this.#wanted = true;
    this.#state = { ...this.#state, error: null };
    if (this.#attached === this.#current) {
      void this.#start();
    }
    this.#pump();
    this.#emit();
  };

  pause = (): void => {
    this.#wanted = false;
    this.#audio?.pause();
    this.#emit();
  };

  /** Moves to `ms` in the recording, playing on from there if it played. */
  seek = (ms: number): void => {
    this.#moveTo(ms);
    this.#pump();
    this.#emit();
  };

  /** Stops and lets every clip go. */
  release = (): void => {
    this.#generation += 1;
    this.#wanted = false;
    this.#detach();
    for (const url of this.#urls.values()) {
      URL.revokeObjectURL(url);
    }
    this.#urls.clear();
    this.#missed = -1;
    this.#emit();
  };

  #moveTo(ms: number) {
    const { index, offset } = locate(this.#session, ms);
    const start = this.#session.clips[index]?.start ?? 0;
    if (index === this.#attached && this.#audio !== null) {
      this.#audio.currentTime = offset / 1000;
    } else {
      this.#current = index;
      this.#offset = offset;
      this.#detach();
      this.#prune();
      if (this.#urls.has(index)) {
        this.#attach();
      }
    }
    this.#state = { ...this.#state, position: start + offset };
  }

  #element(): HTMLAudioElement {
    if (this.#audio !== null) {
      return this.#audio;
    }
    const audio = document.createElement("audio");
    audio.preload = "auto";
    audio.addEventListener("timeupdate", () => {
      const start = this.#session.clips[this.#attached]?.start;
      if (start !== undefined) {
        this.#state = {
          ...this.#state,
          position: start + audio.currentTime * 1000,
        };
        this.#emit();
      }
    });
    // A clip that ends pauses first: only another pause stops the recording.
    audio.addEventListener("pause", () => {
      if (!audio.ended && this.#attached === this.#current) {
        this.#wanted = false;
        this.#emit();
      }
    });
    audio.addEventListener("ended", () => {
      this.#next();
    });
    // A clip the browser can't play is let go, so play reads it again.
    audio.addEventListener("error", () => {
      const url = this.#urls.get(this.#attached);
      if (url === undefined || audio.getAttribute("src") === null) {
        return;
      }
      this.#urls.delete(this.#attached);
      this.#detach();
      URL.revokeObjectURL(url);
      this.#fail(unplayable);
    });
    this.#audio = audio;
    return audio;
  }

  #attach() {
    const url = this.#urls.get(this.#current);
    if (url === undefined) {
      return;
    }
    const audio = this.#element();
    audio.src = url;
    audio.currentTime = this.#offset / 1000;
    this.#attached = this.#current;
    if (this.#wanted) {
      void this.#start();
    }
  }

  #detach() {
    const audio = this.#audio;
    this.#attached = -1;
    if (audio !== null && audio.getAttribute("src") !== null) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
  }

  async #start() {
    const audio = this.#audio;
    if (audio === null) {
      return;
    }
    try {
      await audio.play();
    } catch (error: unknown) {
      // A play cut short by a seek or a pause is no failure.
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      this.#fail(
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "Your browser blocked playback. Press play again."
          : unplayable
      );
    }
  }

  #next() {
    const next = this.#current + 1;
    const entry = this.#session.clips[next];
    if (entry === undefined) {
      this.#wanted = false;
      this.#state = { ...this.#state, position: this.#session.total };
      this.#emit();
      return;
    }
    this.#current = next;
    this.#offset = 0;
    this.#state = { ...this.#state, position: entry.start };
    if (this.#urls.has(next)) {
      this.#attach();
    } else {
      this.#detach();
    }
    this.#prune();
    this.#pump();
    this.#emit();
  }

  /** Lets go of every clip but the current one and the one after it. */
  #prune() {
    for (const [index, url] of this.#urls) {
      if (index !== this.#current && index !== this.#current + 1) {
        URL.revokeObjectURL(url);
        this.#urls.delete(index);
      }
    }
  }

  /** Reads the clip that is needed next, if none is being read. */
  #pump() {
    if (this.#reading || !this.#wanted) {
      return;
    }
    const ahead = this.#current + 1;
    let index: number | null = null;
    if (!this.#urls.has(this.#current)) {
      index = this.#current;
    } else if (
      ahead < this.#session.clips.length &&
      !this.#urls.has(ahead) &&
      this.#missed !== ahead
    ) {
      index = ahead;
    }
    const entry = index === null ? undefined : this.#session.clips[index];
    if (index === null || entry === undefined) {
      return;
    }
    void this.#fetch(index, entry.clip);
  }

  async #fetch(index: number, clip: LabRecordingClip) {
    const generation = this.#generation;
    this.#reading = true;
    let result: ClipRead;
    try {
      result = await this.#read(clip);
    } catch {
      result = { error: unplayable };
    }
    this.#reading = false;
    if (generation !== this.#generation) {
      this.#pump();
      return;
    }
    const current = index === this.#current;
    if ("error" in result) {
      if (current) {
        this.#fail(result.error);
        return;
      }
      if (index === this.#current + 1) {
        this.#missed = index;
      }
    } else if (current || index === this.#current + 1) {
      // Read at last: a seek back reads it ahead again like any other.
      if (index === this.#missed) {
        this.#missed = -1;
      }
      this.#urls.set(index, URL.createObjectURL(result.wav));
      if (current && this.#attached !== index) {
        this.#attach();
      }
    }
    this.#pump();
    this.#emit();
  }

  #fail(error: string) {
    this.#wanted = false;
    this.#audio?.pause();
    this.#state = { ...this.#state, error };
    this.#emit();
  }

  #emit() {
    const playing = this.#wanted;
    const loading = playing && this.#attached !== this.#current;
    if (playing !== this.#state.playing || loading !== this.#state.loading) {
      this.#state = { ...this.#state, playing, loading };
    }
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

const styles = stylex.create({
  // Docked under the page's bar while what follows it (the transcript)
  // scrolls, so play and pause stay in reach while reading.
  player: {
    position: "sticky",
    insetBlockStart: size.appShellBar,
    zIndex: 1,
    display: "grid",
    gap: space["3"],
    minWidth: 0,
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderRadius: radius.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  bar: {
    display: "flex",
    flexWrap: { default: "nowrap", [media.maxSm]: "wrap" },
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    fontVariantNumeric: "tabular-nums",
  },
  // On a phone the timeline takes a row of its own, under the buttons.
  timeline: {
    flexGrow: 1,
    flexBasis: { default: "auto", [media.maxSm]: "100%" },
    minWidth: 0,
    marginInline: space["2"],
  },
  time: { flexShrink: 0, marginInlineStart: space["1"] },
  marks: {
    display: "grid",
    fontVariantNumeric: "tabular-nums",
    gap: space["1"],
    maxHeight: "18rem",
    overflowY: "auto",
    overscrollBehavior: "contain",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  mark: {
    display: "grid",
    gridTemplateColumns: "3.5rem minmax(0, 1fr)",
    alignItems: "baseline",
    gap: space["3"],
    paddingBlock: space["1"],
    paddingInline: space["2"],
    borderRadius: radius.md,
  },
  current: { backgroundColor: colors.muted },
});

const seconds = (ms: number) => Math.floor(ms / 1000);

/** What a button that plays from transcript line `line` (from 0) does. */
export const playFromWords = (line: number) =>
  `Play from ${leadMs / 1000} seconds before line ${line + 1} was saved`;

/** How far the skip buttons move, in ms. */
const skipMs = 10_000;

/** A transcript line the player can go to, with who said it. */
export interface Mark extends LineMark {
  speaker: string;
}

/**
 * The recording's controls: play or pause, skip back and on, the time and
 * a timeline to seek on, docked while the page scrolls; then, folded, the
 * transcript lines to hear from, the one playing marked. Give it a `key`
 * of its clips: a new recording is a new player. `onPlayer` hears the
 * player once it is there, so the page's transcript can play from a line,
 * and null once it goes.
 */
export const RecordingPlayer = ({
  session,
  read,
  marks,
  onPlayer,
}: {
  session: Session;
  read: ReadClip;
  marks: readonly Mark[];
  onPlayer?: (player: RecordingPlayback | null) => void;
}) => {
  // oxlint-disable-next-line react/hook-use-state -- one player for the recording's life, never set
  const [player] = useState(() => new RecordingPlayback(session, read));
  useEffect(() => {
    onPlayer?.(player);
    return () => {
      onPlayer?.(null);
      player.release();
    };
  }, [player, onPlayer]);
  const state = useSyncExternalStore(
    player.subscribe,
    player.snapshot,
    player.snapshot
  );
  // While a thumb is dragged it shows where it is; the clip is read only once it is let go.
  const [scrub, setScrub] = useState<number | null>(null);
  const total = seconds(session.total);
  const shown = scrub ?? seconds(state.position);
  const label = state.playing ? "Pause recording" : "Play recording";
  // The line heard now: the last one whose place has been reached.
  const playing =
    state.position > 0 || state.playing
      ? marks.findLast((mark) => mark.at <= state.position)?.line
      : undefined;
  const skip = (by: number) => {
    player.seek(Math.min(Math.max(0, state.position + by), session.total));
  };
  return (
    <>
      <div {...stylex.props(styles.player)}>
        <div {...stylex.props(styles.bar)}>
          <Button
            variant="default"
            size="icon-sm"
            aria-label={state.loading ? "Loading recording" : label}
            aria-busy={state.loading || undefined}
            onClick={() => {
              player.toggle();
            }}
          >
            {state.loading ? (
              <Spinner />
            ) : (
              <Icon icon={state.playing ? PauseIcon : PlayIcon} />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Back ${skipMs / 1000} seconds`}
            disabled={state.position <= 0}
            onClick={() => {
              skip(-skipMs);
            }}
          >
            <Icon icon={GoBackward10Icon} />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Forward ${skipMs / 1000} seconds`}
            disabled={state.position >= session.total}
            onClick={() => {
              skip(skipMs);
            }}
          >
            <Icon icon={GoForward10Icon} />
          </Button>
          <Text size="sm" color="muted" as="span" style={styles.time}>
            {`${clock(shown * 1000)} / ${clock(session.total)}`}
          </Text>
          <Slider
            thumbLabels={["Playback position"]}
            min={0}
            max={Math.max(total, 1)}
            step={1}
            value={Math.min(shown, total)}
            format={(value: number) =>
              `${clock(value * 1000)} of ${clock(session.total)}`
            }
            onValueChange={(value: number | number[]) => {
              setScrub(Array.isArray(value) ? (value[0] ?? 0) : value);
            }}
            onValueCommitted={(value: number | number[]) => {
              setScrub(null);
              player.seek(
                (Array.isArray(value) ? (value[0] ?? 0) : value) * 1000
              );
            }}
            style={styles.timeline}
          />
        </div>
        {state.error === null ? null : (
          <Alert variant="destructive">
            <AlertTitle>{state.error}</AlertTitle>
          </Alert>
        )}
      </div>
      {marks.length === 0 ? null : (
        <Accordion>
          <AccordionItem value="marks">
            <AccordionTrigger>
              {`Transcript lines with audio · ${marks.length}`}
            </AccordionTrigger>
            <AccordionContent>
              <ul
                {...stylex.props(styles.marks)}
                aria-label="Transcript lines with audio"
              >
                {marks.map((mark) => (
                  <li
                    key={mark.line}
                    aria-current={mark.line === playing ? "true" : undefined}
                    {...stylex.props(
                      styles.mark,
                      mark.line === playing && styles.current
                    )}
                  >
                    <Button
                      variant="ghost"
                      size="xs"
                      aria-label={playFromWords(mark.line)}
                      onClick={() => {
                        player.seek(mark.at);
                        player.play();
                      }}
                    >
                      {clock(mark.at)}
                    </Button>
                    <Text size="sm" as="span">
                      {`Line ${mark.line + 1} · ${mark.speaker}`}
                    </Text>
                  </li>
                ))}
              </ul>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      )}
    </>
  );
};
