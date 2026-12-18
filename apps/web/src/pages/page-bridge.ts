import type {
  FrameCall,
  PreviewApplied,
  PreviewLoad,
  PageBridge,
  Theme,
} from "@grasp-os/runtime/page";
import { fileIdSchema, fileResourceSchema } from "@grasp-os/shared/app-files";
import type { PreviewAt } from "@grasp-os/shared/chat";
import { requestErrors } from "@grasp-os/shared/errors";
import { functionRequestMaxBytes } from "@grasp-os/shared/function-limits";
import { portTransport } from "@grasp-os/shared/page-port";
import {
  rpcArgumentDepth,
  rateLimited,
  pageErrors,
  pageHrefSchema,
  pageLimits,
} from "@grasp-os/shared/pages";
import type { PageProblem } from "@grasp-os/shared/pages";
import {
  accountedTransport,
  rpcCopyNodeBounds,
} from "@grasp-os/shared/rpc-accounting";
import { boundedRpcTarget } from "@grasp-os/shared/rpc-target";
import { takeToken } from "@grasp-os/shared/token-bucket";
import type { TokenBucket } from "@grasp-os/shared/token-bucket";
import { RpcSession, RpcStub } from "capnweb";

import { errorMessage } from "../error-words.ts";

// What a page's frame reaches through its port, and nothing else: what is
// Grasp's page's alone (a decision confirmed in its dialog, a link opened,
// a file saved, a key that renews the frame's cookie, core's refusals in
// the person's words, where the page's address is, its theme, its
// heartbeat while the frame's own call waits), never its App's data.
// Its calls, live queries, streams, files and problems go to its App's own
// address (runtime/src/app/frame-link.ts). Everything the frame sends is
// untrusted.
//
// The frame's traffic is bounded: each message in size and nodes
// (`pageLimits.rpc`, by the accountant on the port, which ends the session
// over one that is too much) and in depth (by Cap'n Web), what each call
// of the bridge's gets to the same depth and size however many messages
// built it (a value one message refers to from another's:
// `FrameRpcTarget`), its requests by rate.
//
// Closing the bridge ends the session: the port closes, and everything the
// frame held through it is let go.

/**
 * What a frame's bridge reaches, checked by the bridge first: a running
 * App's page, or a draft's preview (page-host.ts).
 */
export interface FrameTarget {
  /** Answers a decision of one of the App's runs, once the person confirmed it. */
  decide: (run: string, decision: string, answer: unknown) => Promise<unknown>;
  /**
   * Opens a link the frame asked for (page-links.ts), the person's click
   * taken as it is called: resolves once it is open.
   */
  openLink: (resource: unknown, url: unknown) => Promise<void>;
  /**
   * A running App's alone: saves file `file` of the App's files resource
   * `resource`, names the bridge checked, for the person's click in the
   * frame, taken before anything is awaited (page-host.ts); refused at
   * its address, `renew` has the frame renew its cookie (page-saves.ts),
   * or fails for a frame that handed no renewal.
   */
  save?: (
    resource: string,
    file: string,
    renew: () => Promise<void>
  ) => Promise<void>;
  /**
   * A key that renews the frame's cookie at its own App's address, which
   * the target knows: never one the frame names (core's `pages.renew`).
   */
  renew: () => Promise<string>;
  /**
   * Holds the page's heartbeat while a call of the frame's waits on its
   * own socket (tab-link.ts `keepAlive`): `onDropped` once core no longer
   * answers. Returns what lets go of it.
   */
  keepAlive: (onDropped: () => void) => () => void;
  /** Where in the App the frame opens: the route the page's address carries. */
  location: () => string;
  /**
   * The frame's router went to `href`, a path of the App's own
   * (`pageHrefSchema`): the target carries it in the page's address, as
   * a new entry (`push`) or in place of the current one.
   */
  navigated: (href: string, push: boolean) => void;
  /**
   * Takes what tells the frame's router where the page's address says the
   * App is, which the target calls whenever that changes without the
   * frame asking (back, forward, a link of the page's).
   */
  follow: (toFrame: (href: string) => void) => void;
  /**
   * Whether the page holds unsaved edits or an unknown outcome now: the
   * target confirms once before the page leaves it while it does.
   */
  leaveGuard: (guarded: boolean) => void;
  /** How a call, live query or stream of the frame's went (`FrameCall`). */
  called?: (call: FrameCall) => void;
  /**
   * The App's preview's alone: the frame ran into a problem of `kind`;
   * answers the build of the draft's page code it runs now.
   */
  reported?: (kind: PageProblem["kind"]) => PreviewAt;
  /**
   * An App's card picture's alone (page-picture.ts): a made-up answer of
   * the query the frame's `request` reads.
   */
  sample?: (request: string) => Promise<unknown>;
  /**
   * The App's preview's alone: takes the frame's receiver of its draft's
   * updates (preview-updates.ts), which only the target calls. A live
   * page's target has none, and nothing is ever sent to its frame.
   */
  followUpdates?: (
    toFrame: (load: PreviewLoad) => Promise<PreviewApplied>
  ) => void;
  /**
   * The App's editable preview's alone: asks the page to open a fresh
   * preview frame once the person clicked Try again on an outdated build.
   * Absent on live pages and read-only previews.
   */
  reopen?: () => void;
}

/** The page's theme, as the `dark` class on its root says (theme.js). */
const pageTheme = (): Theme =>
  document.documentElement.classList.contains("dark") ? "dark" : "light";

type ThemeCallback = (theme: Theme) => void;

/**
 * A stub the frame passed for its theme callback. The page only calls it;
 * a stub of anything else fails in the frame, not here.
 */
const isThemeCallback = (value: unknown): value is RpcStub<ThemeCallback> =>
  value instanceof RpcStub;

type LocationCallback = (href: string) => void;

/** A stub the frame passed for where the page's address goes, as for its theme. */
const isLocationCallback = (
  value: unknown
): value is RpcStub<LocationCallback> => value instanceof RpcStub;

type DroppedCallback = () => void;

/** A stub the frame passed to hear that core no longer answers, as for its theme. */
const isDroppedCallback = (value: unknown): value is RpcStub<DroppedCallback> =>
  value instanceof RpcStub;

type RenewCallback = () => Promise<void>;

/** A stub the frame passed to renew its cookie, once a save is refused at its address. */
const isRenewCallback = (value: unknown): value is RpcStub<RenewCallback> =>
  value instanceof RpcStub;

type LoadReceiver = (load: PreviewLoad) => Promise<unknown>;

/** A stub the frame passed for its receiver of a preview's updates. */
const isLoadReceiver = (value: unknown): value is RpcStub<LoadReceiver> =>
  value instanceof RpcStub;

/** What a frame may answer a version of its page with. */
const previewAnswers: ReadonlySet<unknown> = new Set<PreviewApplied>([
  "broken",
  "applied",
  "failed",
  "reset",
  "refused",
]);

/** Whether `value` is one of `previewAnswers`. */
const isPreviewAnswer = (value: unknown): value is PreviewApplied =>
  previewAnswers.has(value);

/** Sends the page's theme to the frame, until the frame is gone. */
const sendTheme = async (
  toFrame: RpcStub<ThemeCallback>,
  observer: MutationObserver
): Promise<void> => {
  try {
    await toFrame(pageTheme());
  } catch {
    observer.disconnect();
  }
};

/** Waits for `sent`, a call into the frame, never failing on a frame that is gone. */
const quietly = async (sent: Promise<unknown>): Promise<void> => {
  try {
    await sent;
  } catch {
    // The frame is gone, or closed its side: nothing follows it.
  }
};

/** A string the frame passed, at most `most` long, or `page.invalid`. */
const text = (value: unknown, most = Number.POSITIVE_INFINITY): string => {
  if (typeof value !== "string" || value.length > most) {
    throw pageErrors.create("page.invalid");
  }
  return value;
};

/** The longest name or code the frame may say of one of its calls. */
const namedMost = 256;

/** The kinds of problem a page reports. */
const problemKinds: ReadonlySet<unknown> = new Set<PageProblem["kind"]>([
  "error",
  "rejection",
  "console",
  "warning",
]);

/** Whether `value` is one of `problemKinds`. */
const isProblemKind = (value: unknown): value is PageProblem["kind"] =>
  problemKinds.has(value);

/** How a call may have gone. */
const callOutcomes: ReadonlySet<unknown> = new Set<FrameCall["outcome"]>([
  "succeeded",
  "failed",
  "lost",
]);

/** Whether `value` is one of `callOutcomes`. */
const isCallOutcome = (value: unknown): value is FrameCall["outcome"] =>
  callOutcomes.has(value);

/** A short text the frame named something with, null for none; undefined for anything else. */
const shortText = (value: unknown): string | null | undefined =>
  value === null || (typeof value === "string" && value.length <= namedMost)
    ? value
    : undefined;

/** What the frame says of one of its calls, held to its shape; undefined for anything else. */
const frameCallOf = (value: unknown): FrameCall | undefined => {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const name = shortText(Reflect.get(value, "name"));
  const kind = shortText(Reflect.get(value, "kind"));
  const code = shortText(Reflect.get(value, "code"));
  const outcome: unknown = Reflect.get(value, "outcome");
  const waiting: unknown = Reflect.get(value, "waiting");
  return name === undefined ||
    kind === undefined ||
    code === undefined ||
    !isCallOutcome(outcome) ||
    typeof waiting !== "number" ||
    !Number.isSafeInteger(waiting) ||
    waiting < 0
    ? undefined
    : { name, kind, code, outcome, waiting };
};

/** The most a refusal's words may be built from, in UTF-16 code units. */
const wordsMost = pageLimits.report.message;

/**
 * What the bridge extends: each call's arguments arrive within what one
 * message of the frame's may hold (`request.too_deep`,
 * `request.too_large`), before any of the bridge's code sees them.
 */
const FrameRpcTarget = boundedRpcTarget({
  depth: rpcArgumentDepth,
  size: pageLimits.rpc.maxMessageSize,
});

/** How long a leave guard held past its budget waits: one token's worth. */
const guardRetryMs = 60_000 / pageLimits.leaveGuards.perMinute;

class Bridge extends FrameRpcTarget implements PageBridge {
  readonly #target: FrameTarget;
  readonly #cleanups: (() => void)[];
  #requests: TokenBucket | undefined;
  /** What it told of its calls, apart from its requests: a busy App keeps both. */
  #calls: TokenBucket | undefined;
  #reports: TokenBucket | undefined;
  #leaveGuards: TokenBucket | undefined;
  #navigations: TokenBucket | undefined;
  /** The newest leave guard held back past its budget, and its retry. */
  #heldGuard: { guarded: boolean; stop: () => void } | undefined;
  #themed = false;
  #followed = false;
  #refreshed = false;
  /** Lets go of the heartbeat the frame holds (`keepAlive`), while it does. */
  #alive: (() => void) | undefined;
  /** What renews the frame's cookie, once it handed it (`renewal`). */
  #renewal: RpcStub<RenewCallback> | undefined;

  constructor(target: FrameTarget, cleanups: (() => void)[]) {
    super();
    this.#target = target;
    this.#cleanups = cleanups;
    cleanups.push(() => {
      this.letGo();
    });
  }

  /** Counts one request of the frame's, or refuses it: `page.rate_limited`. */
  #request(): void {
    const { taken, bucket } = takeToken(
      this.#requests,
      pageLimits.requests,
      Date.now()
    );
    this.#requests = bucket;
    if (!taken) {
      throw rateLimited();
    }
  }

  async decide(
    run: unknown,
    decision: unknown,
    answer: unknown
  ): Promise<unknown> {
    this.#request();
    return await this.#target.decide(text(run), text(decision), answer);
  }

  /**
   * Opens a link the frame asked for: the page decides whether the person
   * asked, and opens what core answered (page-links.ts).
   */
  async openLink(resource: unknown, url: unknown): Promise<void> {
    this.#request();
    await this.#target.openLink(resource, url);
  }

  /**
   * Saves one of the App's files for the person's click in the frame:
   * `resource` and `file` held to what core names them by
   * (`fileResourceSchema`, `fileIdSchema`), so neither carries a path or
   * a query into the address the page saves from; refused for a frame
   * whose page saves nothing (a preview's, a picture's). The person's
   * click is the target's to take, before anything is awaited.
   */
  async save(resource: unknown, file: unknown): Promise<void> {
    this.#request();
    const { save } = this.#target;
    const named = {
      resource: fileResourceSchema.safeParse(resource),
      file: fileIdSchema.safeParse(file),
    };
    if (save === undefined || !named.resource.success || !named.file.success) {
      throw pageErrors.create("page.invalid");
    }
    await save(named.resource.data, named.file.data, async () => {
      const renew = this.#renewal;
      if (renew === undefined) {
        throw new Error("The frame handed no renewal.");
      }
      await renew();
    });
  }

  /**
   * Once per frame: what renews its cookie, held until the frame goes,
   * for every save core refuses at its address. A frame whose page saves
   * nothing (a preview's, a picture's) has none held.
   */
  renewal(renew: unknown): void {
    if (
      this.#renewal !== undefined ||
      this.#target.save === undefined ||
      !isRenewCallback(renew)
    ) {
      return;
    }
    const toFrame = renew.dup();
    this.#renewal = toFrame;
    this.#cleanups.push(() => {
      toFrame[Symbol.dispose]();
    });
  }

  /** A key that renews the frame's cookie, counted as a request. */
  async renew(): Promise<string> {
    this.#request();
    return await this.#target.renew();
  }

  /**
   * While a call of the frame's waits on its own socket: the page's
   * heartbeat held, and the frame's `onDropped` called once core no
   * longer answers, so it lets go of its socket too. One hold at a time;
   * a new one takes the place of the last.
   */
  keepAlive(onDropped: unknown): void {
    if (!isDroppedCallback(onDropped)) {
      return;
    }
    this.letGo();
    const toFrame = onDropped.dup();
    const stop = this.#target.keepAlive(() => {
      void quietly(toFrame());
    });
    this.#alive = () => {
      stop();
      toFrame[Symbol.dispose]();
    };
  }

  /** Lets go of the hold `keepAlive` took, if there is one. */
  letGo(): void {
    const alive = this.#alive;
    this.#alive = undefined;
    alive?.();
  }

  /**
   * Core's refusal `code`, as core worded it (`message`, and a failed
   * tool's service's `output`), in the page's words (error-words.ts):
   * counted as a request.
   */
  async words(
    code: unknown,
    message: unknown,
    output?: unknown
  ): Promise<string> {
    await Promise.resolve();
    this.#request();
    return errorMessage({
      code: text(code, wordsMost),
      message: text(message, wordsMost),
      ...(output === undefined
        ? {}
        : { details: { output: text(output, wordsMost) } }),
    });
  }

  /** How a call of the frame's went, as often as it may make one; anything else, ignored. */
  called(told: unknown): void {
    const { taken, bucket } = takeToken(
      this.#calls,
      pageLimits.requests,
      Date.now()
    );
    this.#calls = bucket;
    const call = taken ? frameCallOf(told) : undefined;
    if (call !== undefined) {
      this.#target.called?.(call);
    }
  }

  /**
   * A preview's problem of `kind`, within what a page may report: the
   * build its report names. Its report goes to the App's own address.
   */
  async reported(kind: unknown): Promise<PreviewAt> {
    await Promise.resolve();
    const { taken, bucket } = takeToken(
      this.#reports,
      pageLimits.callerReports,
      Date.now()
    );
    this.#reports = bucket;
    const { reported } = this.#target;
    if (!taken) {
      throw rateLimited();
    }
    if (reported === undefined || !isProblemKind(kind)) {
      throw pageErrors.create("page.invalid");
    }
    return reported(kind);
  }

  /**
   * A card picture's read, answered with a made-up sample (page-picture.ts):
   * its request bounded as core bounds a call's; refused for any other
   * frame.
   */
  async sample(request: unknown): Promise<unknown> {
    this.#request();
    const { sample } = this.#target;
    if (sample === undefined) {
      throw pageErrors.create("page.invalid");
    }
    return await sample(text(request, functionRequestMaxBytes));
  }

  /** Where in the App the frame opens, as the page's address carries it. */
  async location(): Promise<string> {
    await Promise.resolve();
    return this.#target.location();
  }

  /**
   * Passes where the frame's router went on, once it is a path of the
   * App's own (`pageHrefSchema`) and within the frame's budget
   * (`pageLimits.navigations`); anything else is dropped, and the page
   * keeps its address. The address is the App's, inside the page's own
   * route for it: no frame names another page, App or origin.
   */
  navigated(href: unknown, push: unknown): void {
    const checked = pageHrefSchema.safeParse(href);
    if (!checked.success || typeof push !== "boolean") {
      return;
    }
    const { taken, bucket } = takeToken(
      this.#navigations,
      pageLimits.navigations,
      Date.now()
    );
    this.#navigations = bucket;
    if (taken) {
      this.#target.navigated(checked.data, push);
    }
  }

  /**
   * Once per frame: what tells its router where the page's address says
   * the App is, whenever that changes without the frame asking.
   */
  follow(onLocation: unknown): void {
    if (this.#followed || !isLocationCallback(onLocation)) {
      return;
    }
    this.#followed = true;
    const toFrame = onLocation.dup();
    this.#cleanups.push(() => {
      toFrame[Symbol.dispose]();
    });
    this.#target.follow((href) => {
      void quietly(toFrame(href));
    });
  }

  /**
   * Whether the page holds unsaved edits now; anything else, ignored.
   * Changes past their budget (`pageLimits.leaveGuards`) are gathered:
   * the newest is passed on once the bucket refills, so the page always
   * ends with what the page said last, however often it said it.
   */
  leaveGuard(guarded: unknown): void {
    if (typeof guarded !== "boolean") {
      return;
    }
    if (this.#heldGuard !== undefined) {
      this.#heldGuard.guarded = guarded;
      return;
    }
    this.#passGuard(guarded);
  }

  /** Passes `guarded` on within budget, or holds it for a retry. */
  #passGuard(guarded: boolean): void {
    const { taken, bucket } = takeToken(
      this.#leaveGuards,
      pageLimits.leaveGuards,
      Date.now()
    );
    this.#leaveGuards = bucket;
    if (taken) {
      this.#target.leaveGuard(guarded);
      return;
    }
    // Stopped with the bridge; let go of once it fired.
    const held = { guarded, stop: (): void => undefined };
    const timer = setTimeout(() => {
      const at = this.#cleanups.indexOf(held.stop);
      if (at !== -1) {
        this.#cleanups.splice(at, 1);
      }
      const newest = this.#heldGuard;
      this.#heldGuard = undefined;
      if (newest !== undefined) {
        this.#passGuard(newest.guarded);
      }
    }, guardRetryMs);
    held.stop = () => {
      clearTimeout(timer);
    };
    this.#heldGuard = held;
    this.#cleanups.push(held.stop);
  }

  /** Once per frame: each call would keep another observer and stub. */
  theme(onTheme: unknown): void {
    if (this.#themed || !isThemeCallback(onTheme)) {
      return;
    }
    this.#themed = true;
    const toFrame = onTheme.dup();
    const observer = new MutationObserver(() => {
      void sendTheme(toFrame, observer);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    void sendTheme(toFrame, observer);
    this.#cleanups.push(() => {
      observer.disconnect();
      toFrame[Symbol.dispose]();
    });
  }

  /**
   * Once per frame, and only to a target that takes updates (a chat's
   * preview's): the frame's receiver of them. What it answers is the
   * frame's word, read as one of the answers it may give, never more:
   * the page decides what the frame is handed (preview-updates.ts).
   */
  refresh(onLoad: unknown): void {
    const follow = this.#target.followUpdates;
    if (this.#refreshed || follow === undefined || !isLoadReceiver(onLoad)) {
      return;
    }
    this.#refreshed = true;
    const toFrame = onLoad.dup();
    this.#cleanups.push(() => {
      toFrame[Symbol.dispose]();
    });
    follow(async (load) => {
      const answer: unknown = await toFrame(load);
      return isPreviewAnswer(answer) ? answer : "refused";
    });
  }

  /**
   * Asks the page to open a fresh preview frame once the person clicked
   * Try again on an outdated build: counted against the frame's requests
   * and ignored on any target that takes none (live pages, read-only
   * previews).
   */
  reopen(): void {
    const { reopen } = this.#target;
    if (reopen === undefined) {
      return;
    }
    const { taken, bucket } = takeToken(
      this.#requests,
      pageLimits.requests,
      Date.now()
    );
    this.#requests = bucket;
    if (taken) {
      reopen();
    }
  }
}

/**
 * What a frame reaches through its port: the one object `openBridge`
 * serves, a {@link FrameRpcTarget}.
 */
const frameBridge = (
  target: FrameTarget,
  cleanups: (() => void)[]
): PageBridge & InstanceType<typeof FrameRpcTarget> =>
  new Bridge(target, cleanups);

/**
 * Serves the bridge to `target` on `port`, the page's end of the frame's
 * channel. Returns what closes it: the session ends, the port closes, and
 * what the bridge kept for the frame (its theme observer, the stubs the
 * frame held) is let go. Closing it twice does nothing.
 *
 * `onBroken` is called if the session ends any other way: the frame sent
 * a message over the limits, or something that isn't a message, or closed
 * its end. Every call of the page's fails from then on, so the page has
 * to say so; the bridge is closed already.
 */
export const openBridge = (
  port: MessagePort,
  target: FrameTarget,
  onBroken: () => void
): (() => void) => {
  const cleanups: (() => void)[] = [];
  // Cap'n Web copies in full every value one message refers to from an
  // earlier one, and keeps every value pushed until it is released, before
  // any of the bridge's code runs, so a page could crash its tab the way
  // an unbounded connection could crash core. The accountant wraps the
  // port: it refuses a message longer than the port's or of too many nodes
  // before parsing it, parses it once and hands the value to Cap'n Web
  // (which then checks only depth and digits), and ends the session once
  // what the messages copy or hold would outgrow one message's budget or
  // the session's (`pageLimits.rpcHeldBytes`); `onBroken` then tells the
  // page, as for any other way the session ends.
  const session = new RpcSession(
    accountedTransport(
      portTransport(port),
      {
        ...rpcCopyNodeBounds,
        maxMessageBytes: pageLimits.rpc.maxMessageSize,
        maxSessionBytes: pageLimits.rpcHeldBytes,
      },
      () => requestErrors.create("request.too_expensive")
    ),
    frameBridge(target, cleanups),
    {
      limits: {
        maxDepth: pageLimits.rpc.maxDepth,
        maxBigIntDigits: pageLimits.rpc.maxBigIntDigits,
      },
    }
  );
  const frame = session.getRemoteMain();
  let open = true;
  const close = (): void => {
    if (!open) {
      return;
    }
    open = false;
    // A copy: a held leave guard takes itself off the list as it fires.
    for (const cleanup of cleanups.splice(0)) {
      cleanup();
    }
    frame[Symbol.dispose]();
    port.close();
  };
  frame.onRpcBroken(() => {
    // Not when the page closed it itself.
    if (open) {
      close();
      onBroken();
    }
  });
  return close;
};
