// What the research site hands the interview with its API (api.ts
// `reachLab`): the recorder of a conversation they agreed to have recorded,
// and the measures taken of a visit. The site has both
// (apps/research/client); an employee's interview runs with
// `noRecorder` and `noMetrics`.

/** `full`: no room for more audio. Hold the interview and keep existing clips. */
export type RecordingStatus =
  | "off"
  | "ready"
  | "recording"
  | "saving"
  | "failed"
  | "full";

/** One conversation being recorded. */
export interface Capture {
  /** Both channels run through the recorder: true at its first frames, false if it ends first. */
  started: Promise<boolean>;
  mute: (held: boolean) => void;
  onFirstAgentAudio: (heard: () => void) => void;
  /** Ends it and lets go of its clips: none of it is kept from here on. */
  discard: () => void;
  /** Ends it: its last clip is sent. */
  stop: () => void;
}

/** The consent a conversation that has to be recorded is joined under. */
export interface RequiredCapture {
  current: () => boolean;
  canUnmute: (started: boolean | undefined) => boolean;
}

export interface Recorder {
  subscribe: (listener: () => void) => () => void;
  status: () => RecordingStatus;
  /** The interview can't go on unrecorded. */
  required: () => boolean;
  /** The consent there is, where recording is required; null where it isn't. */
  requiredCapture: () => RequiredCapture | null;
  /** Whether a spoken conversation may be asked of core ahead: not where the recording it needs can't run. */
  recordable: () => boolean;
  /**
   * Before a spoken conversation is opened: whether the recording it needs
   * can start here. One that can't fails now, before a conversation is
   * spent on it. True whenever none is needed.
   */
  ready: () => boolean;
  /**
   * On the press that starts or continues the conversation: readies the
   * audio a recording will run in. Nothing is captured yet.
   */
  prime: () => void;
  /**
   * Records the conversation under the consent there is; null without one,
   * after a failure, or while another capture runs. `failedNow` is told
   * when this capture or its uploads fail.
   */
  record: (
    conversation: object,
    pass: string,
    muted: boolean,
    failedNow?: () => void
  ) => Capture | null;
  /** Stops a capture that runs, also one still awaiting its first frames. */
  stop: () => void;
  /**
   * Before the interview counts as complete: whether every clip was saved,
   * once the uploads still in flight are done. True whenever the recording
   * isn't required.
   */
  saved: () => Promise<boolean>;
}

/** Measures of the talk, cumulative across visits. All but `begin` do nothing until it was called, or an earlier visit's were restored. */
export interface Metrics {
  begin: (width: number) => void;
  /** The conversation is heard again; `speaking` when Stephen talks. */
  listen: (speaking: boolean) => void;
  pause: () => void;
  participant: (speaking: boolean) => void;
  interviewer: (speaking: boolean) => void;
  failure: (kind: "connectionFailures" | "microphoneFailures") => void;
  clear: () => void;
}

const nothing = (): void => {
  // An employee's interview: nothing is recorded or measured.
};

/** An employee's interview: nothing is recorded, and nothing waits on it. */
export const noRecorder: Recorder = {
  subscribe: () => nothing,
  status: () => "off",
  required: () => false,
  requiredCapture: () => null,
  recordable: () => true,
  ready: () => true,
  prime: nothing,
  record: () => null,
  stop: nothing,
  saved: async () => await Promise.resolve(true),
};

export const noMetrics: Metrics = {
  begin: nothing,
  listen: nothing,
  pause: nothing,
  participant: nothing,
  interviewer: nothing,
  failure: nothing,
  clear: nothing,
};
