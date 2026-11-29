import type { PreviewRefresh } from "@grasp-os/shared/chat";

import type { StageFields } from "./build-stages.ts";
import { sealedBy } from "./draft-seals.ts";

// What the App's preview object built of the draft (app-preview.ts), for
// every open and update of it: built and staged once per change of the
// draft (`prepare`), by the object, for every builder, as chats' objects
// do their work when something changes and sleep in between. An open is
// then a lookup: the build kept, confirmed staged with one `head`, and
// the viewer's own frame token and lease (app-preview-rpc.ts). A build of
// another toolchain (a release that changed the compiler or the kit)
// still opens at once, while the draft is built again for this one; only
// a build nobody kept (none yet, or one the sweep took) is built as the
// open asks, by the same `prepare`. A deploy that changes neither builds
// nothing again: core deploys many times a day.
//
// Kept in the object's own storage, which only it writes and which goes
// with the App (`discard`): a small record naming the staged frame. The
// frame itself is in R2, checked as it is served every time (page-frame.ts:
// core's MAC over the manifest and each module, every package graph it
// bundles still approved). One record is kept, the last build that built:
// it stands in while a newer change builds, or doesn't build. It names the
// package graphs it bundles, which are checked still approved every time
// it is handed out (app-preview.ts), as its frame's document checks them:
// a revocation the object never heard of hands out nothing of it either.

/** Raised with each change of what a kept build holds: one of another format is none. */
export const previewResultFormat = 2;

/** Where the object keeps the last build that built. */
const resultKey = "built";

/** A build of the App's preview of its draft, as the object keeps it. */
export interface PreviewResult {
  readonly format: typeof previewResultFormat;
  /**
   * What built it (`sealedBy` then: the toolchain and core's seal code). A
   * build of another is the draft's last, not its build now.
   */
  readonly toolchain: string;
  /** The draft's revision it was built at. */
  readonly revision: number;
  /** Its frame's artifact, staged (page-frame.ts `previewFrame`). */
  readonly artifact: string;
  readonly refresh: PreviewRefresh;
  /** The approved package graphs its modules bundle (`graphsOfModules`). */
  readonly graphs: readonly string[];
  /** The draft had no page that builds: the App's version built in its place. */
  readonly fallback?: true;
}

/** Why the draft at one revision didn't build, and whether that is its own doing. */
interface Failed {
  readonly revision: number;
  readonly error: Error;
  /** Its code's own failure, the same at every try: not tried again for that revision. */
  readonly own: boolean;
}

/** How an ask is answered: with what the build that covered it said of itself. */
type Answer = (said?: StageFields) => void;

/**
 * The builds of one App's preview, in its object: the last that built,
 * kept in the object's storage, why the latest didn't, kept in memory (a
 * restart builds it again), and the one build running. One prepare at a
 * time: a change while one runs has the draft read again once it settled,
 * so of a burst of writes only the first and the last are built.
 */
export class PreviewResults {
  readonly #storage: SyncKvStorage;
  #running: Promise<void> | undefined;
  #again = false;
  /** The asks the next build answers, each with what that build said of itself. */
  readonly #asking: Answer[] = [];
  #failed: Failed | undefined;
  /** How often what decides a build changed under the same revision (`drop`). */
  #generation = 0;
  /** The generation the build under way began at (`begin`), if it began one. */
  #begun: number | undefined;
  #discarded = false;

  constructor(storage: SyncKvStorage) {
    this.#storage = storage;
  }

  /** The last build that built, if one is kept, of any toolchain. */
  kept(): PreviewResult | undefined {
    const kept = this.#storage.get<PreviewResult>(resultKey);
    return kept?.format === previewResultFormat ? kept : undefined;
  }

  /**
   * Which `drop` a build starting now builds after: what it keeps or fails
   * is said of it. Its asks are answered once it ended unless a `drop`
   * came while it ran (`prepare`).
   */
  begin(): number {
    this.#begun = this.#generation;
    return this.#generation;
  }

  /**
   * Keeps `result` as the last build that built, unless the App was
   * removed, or what decides it changed since its build began at
   * `generation` (`drop`): then it is of what no longer holds.
   */
  keep(
    result: Omit<PreviewResult, "format" | "toolchain">,
    generation: number
  ): void {
    if (this.#discarded || generation !== this.#generation) {
      return;
    }
    this.#storage.put(resultKey, {
      ...result,
      format: previewResultFormat,
      toolchain: sealedBy,
    });
    this.#failed = undefined;
  }

  /**
   * Notes why the draft at `revision` didn't build, by a build begun at
   * `generation` (`keep`). Its own failure, by the toolchain now, leaves a
   * build of another toolchain standing for nothing: that one is shown
   * only while the draft builds again for this one, never in place of a
   * draft that doesn't, so it goes.
   */
  fail(
    revision: number,
    error: unknown,
    own: boolean,
    generation: number
  ): void {
    if (generation !== this.#generation) {
      return;
    }
    if (own && this.kept()?.toolchain !== sealedBy) {
      this.#storage.delete(resultKey);
    }
    this.#failed = {
      revision,
      error: error instanceof Error ? error : new Error(String(error)),
      own,
    };
  }

  /**
   * What decides a build changed while the draft's revision didn't (its
   * approved packages, one revoked as malware among them): nothing built
   * or failed before stands for it any more, so no frame is handed a
   * build that bundles what is no longer approved, and the next build
   * builds the draft again.
   */
  drop(): void {
    this.#generation += 1;
    this.#storage.delete(resultKey);
    this.#failed = undefined;
  }

  /** Why the draft at `revision` didn't build, if it was tried and didn't. */
  failure(revision: number): Failed | undefined {
    return this.#failed?.revision === revision ? this.#failed : undefined;
  }

  /** Whether the App was removed: nothing is built for it any more. */
  get discarded(): boolean {
    return this.#discarded;
  }

  /**
   * Runs `once`, the build of the draft as it is now, until the draft
   * stopped changing under it: joined by every ask while it runs, which it
   * runs once more for. Answers each ask with what the first pass begun
   * after it that no `drop` overtook said of itself (its stages, `once`'s
   * answer; undefined for none, the draft built already or the App
   * removed); `once` never throws.
   */
  async prepare(
    once: () => Promise<StageFields | undefined>
  ): Promise<StageFields | undefined> {
    const { promise, resolve } = Promise.withResolvers<
      StageFields | undefined
    >();
    this.#asking.push((said) => {
      resolve(said);
    });
    if (this.#running !== undefined) {
      this.#again = true;
      return await promise;
    }
    const run = async (): Promise<void> => {
      let asked: Answer[] = [];
      try {
        do {
          this.#again = false;
          asked = this.#asking.splice(0);
          const noted = this.#generation;
          this.#begun = undefined;
          // oxlint-disable-next-line no-await-in-loop -- one after the other, by design
          const said = await once();
          // A build that what decides it changed under (`drop`) kept
          // nothing, and a pass that found the draft built found what that
          // change dropped: the next build, which that change asked for,
          // answers their asks too. A pass that built is judged by the
          // generation it began at, after the draft's read.
          if ((this.#begun ?? noted) === this.#generation) {
            for (const answer of asked.splice(0)) {
              answer(said);
            }
          } else {
            this.#asking.unshift(...asked.splice(0));
          }
        } while (this.#again && !this.#discarded);
      } finally {
        this.#running = undefined;
        // Asks no build answered: the App removed, or a build that threw.
        for (const answer of [...asked, ...this.#asking.splice(0)]) {
          answer();
        }
      }
    };
    this.#running = run();
    return await promise;
  }

  /**
   * Builds nothing more, and keeps nothing from now on: the App went. A
   * build under way is not waited for; it keeps nothing once it ends, and
   * deletes what it staged (app-preview.ts `#prepareNow`).
   */
  discard(): void {
    this.#discarded = true;
    this.#storage.delete(resultKey);
  }
}
