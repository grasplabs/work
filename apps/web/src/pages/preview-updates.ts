import type { PreviewApplied, PreviewLoad } from "@grasp-os/runtime/page";
import { shownAt } from "@grasp-os/shared/chat";
import type {
  PreviewAt,
  PreviewRefresh,
  PreviewUpdate,
} from "@grasp-os/shared/chat";
import { draftSealFailures } from "@grasp-os/shared/functions";
import { platformLimits } from "@grasp-os/shared/platform-limits";

import { reconnectDelay, wait } from "../core.ts";

// The page's side of the App's preview taking its draft's writes in the
// frame it has open (spec 19.2.1): each time core says the draft is
// at a newer revision, the page asks core for the previewed page at
// that revision (`apps.preview.update`, which builds each revision once,
// for every preview that asks for it, and stages its modules) and hands
// the frame the address of the page's module over the frame's own
// bridge; the frame imports it, loading from core only the modules the
// write changed, and swaps it in with React Fast Refresh (@grasp-os/runtime's
// preview-updates.ts). The frame isn't started again, so what the page
// holds stays.
//
// The page decides what the frame is handed, never the frame:
// - only an update core answered for the App the frame was opened for,
//   and only of a revision past the one the frame shows: one asked at a
//   time, then the newest the chat named while it was asked;
// - when an update would import a module the frame evaluated before but
//   no longer runs (an update back to an earlier write, or the version
//   swapped back after one failed to render), a new visit, under which
//   the frame evaluates every module afresh: a browser evaluates one
//   address once, and Refresh takes only code evaluated anew;
// - each version under the token for the preview's modules core handed
//   with its last update (`PreviewUpdate`), fresh as its window turns, so
//   a frame open past its first token's life still takes updates in
//   place; a new token, as it changes every module's address, is a new
//   visit;
// - nothing the frame couldn't load as it is: an update on another
//   release's kit (the frame's import map names every file of the kit it
//   opened on, and is fixed), or past the versions and bytes one frame
//   takes (`previewResetRevisions`, `previewResetBytes`, spec 18.1),
//   starts the frame afresh instead; so does a new token's visit whose
//   modules don't evaluate (`#hand`).
//
// When an update doesn't build, doesn't evaluate or fails to render, or
// the page reports a problem, the frame keeps showing the last version
// that worked and the page shows that the problem is being fixed: the
// agent hears of it from the preview's reports (core's
// preview-reports.ts), never the person as a stack trace. While a newer
// revision is on its way (core builds each change as it comes, and
// answers once it is built), the frame keeps showing the one it has and
// the page says it is behind. A build core stopped at a bound
// (`page.build_slow`: its compile stopped at a CPU, memory or time limit,
// as right after a release, or it missed the wait) is asked for again a
// few times, after a pause that grows, the page still behind; one that
// keeps stopping shows as a problem being fixed until the draft's next
// write or the next open.

/**
 * What the preview shows besides the page: whether a problem is being
 * fixed, or whether the frame shows an earlier build than the draft's
 * newest, which is on its way (`behind`).
 */
export type PreviewHealth = "working" | "behind" | "fixing";

/**
 * Why the frame starts afresh: an update it can't take in place
 * (`changed`), or one past what one frame takes (`full`, spec 18.1),
 * which the page says.
 */
export type PreviewReset = "changed" | "full";

/** What the page does for a preview's updates. */
export interface PreviewUpdatesHost {
  /**
   * Asks core for the previewed page of the draft at `revision`, the
   * frame showing the App's `appVersion`, if it shows one.
   */
  fetch: (
    revision: number,
    appVersion: number | undefined
  ) => Promise<PreviewUpdate>;
  /** Says whether a problem of the preview is being fixed. */
  health: (health: PreviewHealth) => void;
  /** Starts the frame afresh: an update can't come in through Refresh. */
  reset: (why: PreviewReset) => void;
  /** The frame shows the build `at` names now: what its calls name. */
  moved: (at: PreviewAt) => void;
}

/** The code `error` carries, if any. */
const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null
    ? Reflect.get(error, "code")
    : undefined;

/**
 * Whether `error` says the draft's code doesn't build: its pages
 * (`page.build_failed`), or its server code (`draftSealFailures`).
 */
const unbuilt = (error: unknown): boolean => {
  const code = codeOf(error);
  return (
    code === "page.build_failed" ||
    (typeof code === "string" && draftSealFailures.has(code))
  );
};

/**
 * How many times a build core stopped at a bound (`page.build_slow`) is
 * asked for again before the page says a problem is being fixed: each
 * build is a whole compile, so a few, each after a longer pause.
 */
const slowBuildRetries = 3;

/** What the frame's receiver answers each version with. */
type FrameReceiver = (load: PreviewLoad) => Promise<PreviewApplied>;

/**
 * What the frame holds of its modules: the visit it imports in, under
 * which token, the modules it evaluated in it, and those of the version
 * it runs.
 */
interface Evaluated {
  visit: number;
  token: string;
  seen: Set<string>;
  running: ReadonlySet<string>;
}

/**
 * The bytes the frame evaluates loading `version` with `seen` evaluated
 * already: the modules it hasn't, and the CSS.
 */
const newBytes = (
  version: PreviewRefresh,
  seen: ReadonlySet<string> = new Set()
): number => {
  let bytes = version.css.length;
  for (const [address, size] of Object.entries(version.modules)) {
    if (!seen.has(address)) {
      bytes += size;
    }
  }
  return bytes;
};

/**
 * Follows the draft's revisions for one open frame of a preview of
 * `app`, opened at `opened`: `fallback` when that stands in for the
 * draft's page, which didn't build, so the problem is being fixed until a
 * write of the draft shows; `behind` when a newer build is on its way,
 * which may be of the same revision (built by the release before's
 * compiler or kit), so the frame asks for the revision it shows once more
 * and takes another build of it.
 */
export class PreviewUpdates {
  readonly #app: string;
  readonly #host: PreviewUpdatesHost;
  /** The kit's files the frame's import map names: all an update may import. */
  readonly #kit: ReadonlySet<string>;
  #toFrame: FrameReceiver | undefined;
  /** The revision the frame shows. */
  #shown: number;
  /** The newest revision the chat named. */
  #wanted: number;
  /** The newest revision asked for, whatever came of it. */
  #asked: number;
  #asking = false;
  #closed = false;
  /** The build the frame is trying now, while it is handed one. */
  #trying: PreviewAt | undefined;
  /** Whether the frame reported a problem while trying the update it is handed. */
  #troubled = false;
  /** Whether the App's version may have changed under the revision shown (`again`). */
  #again = false;
  /** Whether another build of the revision shown is on its way (`behind`), once. */
  #rebuilt = false;
  #health: PreviewHealth;
  /** The update the frame shows: the last that rendered. */
  #applied: PreviewRefresh;
  #evaluated: Evaluated;
  /** The token core handed last for the preview's modules: what the frame imports under. */
  #token: string;
  /**
   * What the frame took since it started, which bounds it (spec 18.1):
   * the versions it evaluated code of (`previewResetRevisions`), and the
   * bytes of every module it evaluated and every CSS
   * (`previewResetBytes`). A browser never frees a module it evaluated.
   */
  readonly #taken = { revisions: 0, bytes: 0 };

  constructor(
    app: string,
    opened: PreviewRefresh,
    host: PreviewUpdatesHost,
    {
      token,
      fallback = false,
      behind = false,
    }: { token: string; fallback?: boolean; behind?: boolean }
  ) {
    this.#app = app;
    this.#health = "working";
    if (behind) {
      this.#health = "behind";
      this.#again = true;
      this.#rebuilt = true;
    }
    if (fallback) {
      this.#health = "fixing";
    }
    this.#applied = opened;
    this.#host = host;
    this.#kit = new Set(opened.kit);
    this.#shown = opened.revision;
    this.#wanted = opened.revision;
    this.#asked = opened.revision;
    const modules = Object.keys(opened.modules);
    this.#token = token;
    this.#evaluated = {
      visit: 0,
      token,
      seen: new Set(modules),
      running: new Set(modules),
    };
    this.#taken.bytes = newBytes(opened);
  }

  /** What the preview shows besides the page now (`PreviewHealth`). */
  get health(): PreviewHealth {
    return this.#health;
  }

  /** The frame's receiver, once it handed it over: then whatever the chat named since. */
  follow(toFrame: FrameReceiver): void {
    if (this.#toFrame !== undefined || this.#closed) {
      return;
    }
    this.#toFrame = toFrame;
    void this.#run();
  }

  /** The chat says the draft is at `revision` now. */
  revise(revision: number): void {
    if (revision > this.#wanted) {
      this.#wanted = revision;
      void this.#run();
    }
  }

  /**
   * The App has another version now (app-versions.ts): a frame showing a
   * version of the App asks core whether it is still the one to show, and
   * starts afresh on another (`PreviewUpdate`'s `restart`). One showing
   * the draft's own changes keeps them: its draft is over the version it
   * began from.
   */
  again(): void {
    if (this.#applied.appVersion !== undefined) {
      this.#again = true;
      void this.#run();
    }
  }

  /** The frame reported a problem: it is being fixed. */
  problem(): void {
    // Raised while the frame tries an update: that update has it, even
    // once it is applied (it rendered nothing, or logged an error).
    if (this.#trying !== undefined) {
      this.#troubled = true;
    }
    this.#say("fixing");
  }

  /**
   * The build of the page code the frame runs now (`PreviewAt`): the
   * one it is trying while it is handed an update (its first render and
   * mount effects run then, and its failure is reported before the frame
   * answers and the page swaps back), or else the one it shows. What the
   * frame calls and reports names it, so core runs each call on exactly
   * that build, a version of the App on that version's own code, and
   * files a problem, or a page seen, only under the draft's own
   * revision: an update that failed fails that revision's check, and an
   * earlier page's never does.
   */
  runningAt(): PreviewAt {
    return this.#trying ?? shownAt(this.#applied);
  }

  /** Stops following: the frame is gone. */
  close(): void {
    this.#closed = true;
  }

  #say(health: PreviewHealth): void {
    if (!this.#closed && health !== this.#health) {
      this.#health = health;
      this.#host.health(health);
    }
  }

  /**
   * Asks for and hands the frame the newest revision the chat named until
   * none is newer than the last asked for: one at a time.
   */
  async #run(): Promise<void> {
    if (this.#asking || this.#toFrame === undefined) {
      return;
    }
    this.#asking = true;
    try {
      while (!this.#closed && (this.#wanted > this.#asked || this.#again)) {
        // A newer revision is built from the App as it is now anyway.
        const again = this.#again && this.#wanted <= this.#shown;
        this.#again = false;
        this.#asked = Math.max(this.#wanted, this.#asked);
        // Behind while a newer revision is on its way, unless a problem
        // is being fixed: that says more.
        if (!again && this.#health === "working") {
          this.#say("behind");
        }
        // oxlint-disable-next-line no-await-in-loop -- one update at a time
        const update = await this.#ask(again ? this.#shown : this.#asked);
        if (update === undefined) {
          continue;
        }
        // oxlint-disable-next-line no-await-in-loop -- one update at a time
        if (!(await this.#hand(update))) {
          return;
        }
      }
    } finally {
      this.#asking = false;
      // Nothing more on its way: the frame shows what there is to show.
      if (this.#health === "behind") {
        this.#say("working");
      }
    }
  }

  /**
   * Core's answer for the draft at `revision`, the newest the chat named
   * (or the one shown, asked again), for a frame showing what it shows,
   * or undefined when there is none to hand. Core builds each revision
   * once, for every preview that asks for it.
   */
  async #ask(revision: number): Promise<PreviewRefresh | undefined> {
    let answered: PreviewUpdate | undefined;
    for (let retried = 0; answered === undefined; retried += 1) {
      try {
        // Asked for another build of what it shows, it names no version of
        // the App it shows, so core answers the build, never `unchanged`.
        // oxlint-disable-next-line no-await-in-loop -- one ask at a time
        answered = await this.#host.fetch(
          revision,
          this.#rebuilt ? undefined : this.#applied.appVersion
        );
      } catch (error) {
        const slow = codeOf(error) === "page.build_slow";
        if (slow && retried < slowBuildRetries) {
          // Stopped at a bound: asked again after a pause that grows,
          // what the page says left as it is. A revision the chat named
          // meanwhile is asked for in its place.
          // oxlint-disable-next-line no-await-in-loop -- waiting longer between asks
          await wait(reconnectDelay(retried + 1));
          if (this.#closed || this.#wanted > this.#asked) {
            return undefined;
          }
          continue;
        }
        // Its code doesn't build, its pages' or its server code's, or
        // core kept stopping on it: the frame keeps what it shows.
        if (slow || unbuilt(error)) {
          this.#say("fixing");
        }
        // Anything else (the draft moved past it, core out of reach) is
        // asked for at the chat's next revision, which it says.
        return undefined;
      }
    }
    // Only the App the frame was opened for.
    if (answered.app !== this.#app || "unchanged" in answered) {
      return undefined;
    }
    if ("moduleToken" in answered) {
      this.#token = answered.moduleToken;
    }
    // Another version of the App is the one to show: the frame starts
    // afresh on it, as a published App's page does on a new version.
    if ("restart" in answered) {
      this.#reset("changed");
      return undefined;
    }
    // Only a revision past the one it shows, or another build of that one
    // while it is on its way (`behind`).
    const { refresh } = answered;
    // Another build of it: other code, or the same on another kit (a
    // release of it), which the frame then starts afresh on (`#cannotTake`).
    const rebuilt =
      this.#rebuilt &&
      refresh.revision === this.#shown &&
      (refresh.entry !== this.#applied.entry ||
        refresh.kit.some((module) => !this.#kit.has(module)));
    this.#rebuilt = false;
    if (refresh.revision <= this.#shown && !rebuilt) {
      return undefined;
    }
    // What core had when it built: one the chat named since is asked for.
    this.#asked = refresh.revision;
    return refresh;
  }

  /**
   * Hands the frame `update`, and the last version that rendered back
   * should it fail to render: false once the frame is started afresh.
   */
  async #hand(update: PreviewRefresh): Promise<boolean> {
    const cannot = this.#cannotTake(update);
    if (cannot !== undefined) {
      this.#reset(cannot);
      return false;
    }
    // A new visit (a new token, or code the frame left), which evaluates
    // every module again, those no write changed too, at addresses the
    // frame never evaluated.
    const anew = this.#visitFor(update) !== this.#evaluated;
    this.#trying = shownAt(update);
    this.#troubled = false;
    let answer = await this.#load(update);
    this.#trying = undefined;
    if (answer === "failed" && anew) {
      // A module no write changed may not evaluate twice (one defining a
      // custom element, say), and the browser keeps that error at its
      // address for every later import: only a fresh start loads it
      // again. A failure in the same visit is in code a write changed:
      // the agent's to fix, the frame kept.
      this.#reset("changed");
      return false;
    }
    if (answer === "broken") {
      // What rendered last, back, keeping what the page holds.
      const back = this.#cannotTake(this.#applied);
      if (back !== undefined) {
        this.#reset(back);
        return false;
      }
      answer =
        (await this.#load(this.#applied)) === "applied" ? "failed" : "reset";
    }
    if (answer === "reset") {
      this.#reset("changed");
      return false;
    }
    if (answer !== "applied") {
      // Not taken: the frame shows the last version that worked.
      this.#say("fixing");
      return !this.#closed;
    }
    this.#applied = update;
    if (update.revision !== this.#shown) {
      this.#shown = update.revision;
      this.#host.moved(shownAt(update));
    }
    // Working once an update shows without a problem of its own: one it
    // reported as it came in keeps the problem being fixed.
    if (!this.#troubled) {
      this.#say("working");
    }
    return true;
  }

  /**
   * Why the frame can't take `version` as it is, if it can't
   * (`PreviewReset`): a kit file its import map doesn't name, or past
   * what one frame takes.
   */
  #cannotTake(version: PreviewRefresh): PreviewReset | undefined {
    if (!version.kit.every((module) => this.#kit.has(module))) {
      return "changed";
    }
    const { seen } = this.#visitFor(version);
    const evaluates = Object.keys(version.modules).some(
      (address) => !seen.has(address)
    );
    const { revisions, bytes } = this.#taken;
    return revisions + (evaluates ? 1 : 0) <=
      platformLimits.previewResetRevisions &&
      bytes + newBytes(version, seen) <= platformLimits.previewResetBytes
      ? undefined
      : "full";
  }

  /** Whether `version` would run code the frame evaluated and left. */
  #leaves(version: PreviewRefresh): boolean {
    const { seen, running } = this.#evaluated;
    return Object.keys(version.modules).some(
      (address) => seen.has(address) && !running.has(address)
    );
  }

  /**
   * The evaluation the frame imports `version` in: a new one when it
   * would run code it left, or under another token.
   */
  #visitFor(version: PreviewRefresh): Evaluated {
    const { visit, token } = this.#evaluated;
    return this.#leaves(version) || token !== this.#token
      ? {
          visit: visit + 1,
          token: this.#token,
          seen: new Set(),
          running: new Set(),
        }
      : this.#evaluated;
  }

  /** Hands the frame `version`, counting what it evaluates. */
  async #load(version: PreviewRefresh): Promise<PreviewApplied> {
    const toFrame = this.#toFrame;
    if (toFrame === undefined || this.#closed) {
      return "reset";
    }
    const into = this.#visitFor(version);
    const modules = Object.keys(version.modules);
    // Only a version that evaluates code counts toward its versions: what
    // the frame holds grows with that alone. The version swapped back for
    // one that failed to render counts too, as it evaluates its modules
    // anew, at a visit of their own.
    if (modules.some((address) => !into.seen.has(address))) {
      this.#taken.revisions += 1;
    }
    this.#taken.bytes += newBytes(version, into.seen);
    // Whatever it answers, its modules are in the frame's module map now:
    // those that evaluated, and those that failed to.
    const seen = new Set([...into.seen, ...modules]);
    let answer: PreviewApplied;
    try {
      answer = await toFrame({
        entry: version.entry,
        visit: into.visit,
        token: into.token,
        css: version.css,
      });
    } catch {
      // The frame's bridge is gone: the frame is stopped as it is.
      this.#closed = true;
      return "reset";
    }
    // What it registered with Refresh: an update that evaluated, whether
    // it rendered or not; one that didn't registers nothing.
    const registered = answer === "applied" || answer === "broken";
    this.#evaluated = {
      visit: into.visit,
      token: into.token,
      seen,
      running: registered ? new Set(modules) : into.running,
    };
    return answer;
  }

  #reset(why: PreviewReset): void {
    if (!this.#closed) {
      this.#closed = true;
      this.#host.reset(why);
    }
  }
}
