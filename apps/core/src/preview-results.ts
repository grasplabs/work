import { compilerVersion } from "@grasp-os/compiler";
import type { PreviewRefresh } from "@grasp-os/shared/chat";

import { draftSealFormat } from "./draft-seals.ts";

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
// it stands in while a newer change builds, or doesn't build.

/** Raised with each change of what a kept build holds: one of another format is none. */
const previewResultFormat = 1;

/** Where the object keeps the last build that built. */
const resultKey = "built";

/**
 * What builds the preview now: the toolchain (`compilerVersion`: the
 * compiler, the kit and the SDKs) and what core puts in a seal
 * (`draftSealFormat`). A build of another is the draft's last, not its
 * build now.
 */
export const toolchainNow = JSON.stringify([compilerVersion, draftSealFormat]);

/** A build of the App's preview of its draft, as the object keeps it. */
export interface PreviewResult {
  readonly format: typeof previewResultFormat;
  /** What built it (`toolchainNow` then). */
  readonly toolchain: string;
  /** The draft's revision it was built at. */
  readonly revision: number;
  /** Its frame's artifact, staged (page-frame.ts `previewFrame`). */
  readonly artifact: string;
  readonly refresh: PreviewRefresh;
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
  #failed: Failed | undefined;
  /** How often what decides a build changed under the same revision (`drop`). */
  #generation = 0;
  #discarded = false;

  constructor(storage: SyncKvStorage) {
    this.#storage = storage;
  }

  /** The last build that built, if one is kept, of any toolchain. */
  kept(): PreviewResult | undefined {
    const kept = this.#storage.get<PreviewResult>(resultKey);
    return kept?.format === previewResultFormat ? kept : undefined;
  }

  /** Which `drop` a build starting now builds after: what it keeps or fails is said of it. */
  get generation(): number {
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
      toolchain: toolchainNow,
    });
    this.#failed = undefined;
  }

  /** Notes why the draft at `revision` didn't build, by a build begun at `generation` (`keep`). */
  fail(
    revision: number,
    error: unknown,
    own: boolean,
    generation: number
  ): void {
    if (generation !== this.#generation) {
      return;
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
   * runs once more for. Answers once none is left; `once` never throws.
   */
  async prepare(once: () => Promise<void>): Promise<void> {
    if (this.#running !== undefined) {
      this.#again = true;
      await this.#running;
      return;
    }
    const run = async (): Promise<void> => {
      try {
        do {
          this.#again = false;
          // oxlint-disable-next-line no-await-in-loop -- one after the other, by design
          await once();
        } while (this.#again && !this.#discarded);
      } finally {
        this.#running = undefined;
      }
    };
    this.#running = run();
    await this.#running;
  }

  /**
   * Builds nothing more, and keeps nothing from now on: once the build
   * under way stopped, so nothing is staged or kept after the App went.
   */
  async discard(): Promise<void> {
    this.#discarded = true;
    await this.#running;
    this.#storage.delete(resultKey);
  }
}
