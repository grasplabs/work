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
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Slider, SliderLabel } from "@grasp-os/ui/components/slider";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import {
  GoBackward10Icon,
  GoForward10Icon,
  Icon,
  PauseIcon,
  PlayIcon,
} from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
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
import { alignMarks, clock, locate, wavOf } from "./recording.ts";
import type { LineMark, Session } from "./recording.ts";
import type { Speech } from "./speech.ts";

/** One clip's audio, or why there is none. */
export type ClipRead = { wav: Blob; speech: Speech[] } | { error: string };
export type ReadClip = (
  clip: LabRecordingClip,
  start: number
) => Promise<ClipRead>;

const unplayable = "Couldn’t play this clip. Try again.";

/** How the admin asks Research: `requestLab`. */
export type AskResearch = (command: LabCommand) => Promise<LabResult>;

/** Reads one clip of an interview from Research. */
export const readFromResearch = (
  interview: string,
  ask: AskResearch = requestLab
): ReadClip =>
  async function read(clip, start) {
    const result = await ask({
      action: "audio",
      id: interview,
      clip: clip.id,
    });
    if (result.type === "error") {
      return { error: result.message };
    }
    const wav = result.type === "audio" ? wavOf(result.base64, start) : null;
    return wav ?? { error: unplayable };
  };

export interface PlayerState {
  marks: readonly LineMark[];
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
  readonly #marks: readonly LineMark[];
  readonly #speech = new Map<number, Speech[]>();
  #pendingLine: number | null = null;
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
    marks: [],
    playing: false,
    loading: false,
    position: 0,
    error: null,
  };
  readonly #listeners = new Set<() => void>();

  constructor(session: Session, read: ReadClip, marks: readonly LineMark[]) {
    this.#marks = marks;
    this.#state.marks = marks;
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
    this.#pendingLine = null;
    this.#wanted = false;
    this.#audio?.pause();
    this.#emit();
  };

  /** A direct jump can refine its estimate before the first sample plays. */
  playLine = (mark: LineMark): void => {
    this.#jump(mark);
    this.play();
  };

  // Only a line button can request more context. Seek and normal
  // playback never move the cursor when another clip arrives.
  #jump(mark: LineMark) {
    const saved = locate(this.#session, mark.saved).index;
    const index =
      mark.end === undefined ? saved : locate(this.#session, mark.at).index;
    const entry = this.#session.clips[index];
    this.#pendingLine = null;
    if (entry?.clip.channels === 2) {
      if (!this.#speech.has(entry.start)) {
        this.#pendingLine = mark.line;
        this.#moveTo(mark.saved);
        return;
      }
      // Stephen's message can precede his voice by a few seconds.
      const following = this.#session.clips[saved + 1];
      if (
        mark.from === "stephen" &&
        mark.end === undefined &&
        following?.clip.channels === 2 &&
        following.start < mark.latest &&
        !this.#speech.has(following.start)
      ) {
        this.#pendingLine = mark.line;
        this.#moveTo(following.start);
        return;
      }
      // A boundary can be the middle of a sentence. Follow contiguous
      // speech back to its onset, never across missing audio. If no
      // speech matched, check the preceding clip for a delayed save.
      const previous = this.#previousClip(index, mark);
      if (
        previous?.clip.channels === 2 &&
        previous.start + previous.clip.durationMs > mark.earliest &&
        !this.#speech.has(previous.start) &&
        (mark.end === undefined || mark.at - entry.start <= 1500)
      ) {
        this.#pendingLine = mark.line;
        this.#moveTo(previous.start);
        return;
      }
    }
    this.#moveTo(mark.at);
  }

  #previousClip(index: number, mark: LineMark) {
    const previous = this.#session.clips[index - 1];
    // A long reply saved in the same batch can fill multiple clips.
    // Follow it back while its onset still touches the loaded boundary.
    if (
      mark.end === undefined &&
      previous &&
      this.#speech.has(previous.start)
    ) {
      const reply = this.#state.marks.find(
        (other) =>
          other.line > mark.line &&
          other.saved === mark.saved &&
          other.end !== undefined
      );
      if (reply) {
        const first = locate(this.#session, reply.at);
        if (first.offset <= 1500) {
          return this.#session.clips[first.index - 1];
        }
      }
    }
    return previous;
  }

  /** Moves to `ms` in the recording, playing on from there if it played. */
  seek = (ms: number): void => {
    this.#pendingLine = null;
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
    this.#pendingLine = null;
    this.#speech.clear();
    this.#state = { ...this.#state, marks: this.#marks };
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
    void this.#fetch(index, entry.clip, entry.start);
  }

  async #fetch(index: number, clip: LabRecordingClip, start: number) {
    const generation = this.#generation;
    this.#reading = true;
    let result: ClipRead;
    try {
      result = await this.#read(clip, start);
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
      this.#speech.set(start, result.speech);
      const marks = alignMarks(this.#session, this.#marks, this.#speech);
      this.#state = { ...this.#state, marks };
      const jump =
        current && this.#pendingLine !== null
          ? marks.find((mark) => mark.line === this.#pendingLine)
          : undefined;
      if (jump) {
        this.#jump(jump);
      } else if (current && this.#attached !== index) {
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
  // Docked a step under the page's bar while what follows it (the
  // transcript) scrolls, so play and pause stay in reach while reading.
  // The page's own ground round it hides what scrolls past above and
  // beside it, the gap to the bar included.
  player: {
    position: "sticky",
    insetBlockStart: `calc(${size.appShellBar} + ${space["3"]})`,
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
    boxShadow: `0 0 0 ${space["3"]} ${colors.sidebarCard}`,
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
  // The line heard now: it gives way to the timeline, cut short.
  heard: { flexShrink: 1, minWidth: 0, maxWidth: "14rem" },
});

const seconds = (ms: number) => Math.floor(ms / 1000);

/** What a button that plays from transcript line `line` (from 0) does. */
export const playFromWords = (line: number, at: number) =>
  `Play from ${clock(at)} for line ${line + 1}`;

/** How far the skip buttons move, in ms. */
const skipMs = 10_000;

const idle: PlayerState = {
  marks: [],
  playing: false,
  loading: false,
  position: 0,
  error: null,
};
const idleState = () => idle;
const unheard = () => () => {
  // No player: nothing to stop hearing.
};

/** What `player` does now, or that nothing plays while there is none. */
export const usePlayerState = (player: RecordingPlayback | null) =>
  useSyncExternalStore(
    player?.subscribe ?? unheard,
    player?.snapshot ?? idleState,
    player?.snapshot ?? idleState
  );

// A shared save timestamp does not tell us which line was spoken.
// Prefer an actual channel match and leave ambiguous lines unhighlighted.
export const heardLine = (state: PlayerState): LineMark | undefined => {
  const { position, marks } = state;
  if (state.loading || (position === 0 && !state.playing)) {
    return undefined;
  }
  return marks.find(
    (mark) =>
      mark.end !== undefined && mark.at <= position && position < mark.end
  );
};

/**
 * The recording's controls: play or pause, skip back and on, the time, the
 * transcript line heard now and a timeline to seek on, docked while the
 * page scrolls. Give it a `key` of its clips: a new recording is a new
 * player. `onPlayer` hears the player once it is there, so the page's
 * transcript plays from each line and marks the one heard, and null once
 * it goes.
 */
export const RecordingPlayer = ({
  session,
  read,
  marks,
  onPlayer,
}: {
  session: Session;
  read: ReadClip;
  marks: readonly LineMark[];
  onPlayer?: (player: RecordingPlayback | null) => void;
}) => {
  // oxlint-disable-next-line react/hook-use-state -- one player for the recording's life, never set
  const [player] = useState(() => new RecordingPlayback(session, read, marks));
  useEffect(() => {
    onPlayer?.(player);
    return () => {
      onPlayer?.(null);
      player.release();
    };
  }, [player, onPlayer]);
  const state = usePlayerState(player);
  // While a thumb is dragged it shows where it is; the clip is read only once it is let go.
  const [scrub, setScrub] = useState<number | null>(null);
  const total = seconds(session.total);
  const shown = scrub ?? seconds(state.position);
  const label = state.playing ? "Pause recording" : "Play recording";
  const heard = heardLine(state);
  const skip = (by: number) => {
    player.seek(Math.min(Math.max(0, state.position + by), session.total));
  };
  return (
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
        {heard === undefined ? null : (
          <Text size="sm" as="span" truncate style={styles.heard}>
            {`Line ${heard.line + 1} · ${heard.from === "person" ? "Participant" : "Stephen"}`}
          </Text>
        )}
        <Slider
          showValue={false}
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
        >
          <SliderLabel>
            <span {...stylex.props(visuallyHidden)}>Playback position</span>
          </SliderLabel>
        </Slider>
      </div>
      {state.error === null ? null : (
        <Alert variant="destructive">
          <AlertTitle>{state.error}</AlertTitle>
        </Alert>
      )}
    </div>
  );
};
