import { portTransport } from "@grasp-os/shared/page-port";
import type { PageProblem } from "@grasp-os/shared/pages";
import type { PreviewAt } from "@grasp-os/shared/previews";
import { RpcSession } from "capnweb";
import type { RpcStub } from "capnweb";

// What a frame asks of Grasp's page around it, over the port the page
// hands it (Cap'n Web): only what is the page's alone. Its calls, live
// queries, streams, files and problems go to its App's own address
// (frame-link.ts), never through the page; a file is saved by the page,
// which the frame can't download into (`save`).

export type Theme = "light" | "dark";

/**
 * How one call, live query or stream of a frame went: never what it asked
 * with, nor what it was answered, only the function's name and the code it
 * failed with. The frame runs the App's code, so all of it is the App's word.
 */
export interface FrameCall {
  /** The function it asked, and its kind, as its request names them; null when it names none. */
  name: string | null;
  kind: string | null;
  /**
   * `lost`: let go of before it was answered, or its answer lost, with no
   * code to say why.
   */
  outcome: "succeeded" | "failed" | "lost";
  /** The code it failed with, null for any other outcome. */
  code: string | null;
  /** How many calls and live queries of the frame still wait for their first answer. */
  waiting: number;
}

/**
 * What the page gives the frame over its port, and nothing else. Answers
 * and failures come back as they are; a page reads them as its own data.
 */
export interface PageBridge {
  /** Calls `onTheme` with the page's theme now and whenever it changes. */
  theme: (onTheme: (theme: Theme) => void) => void;
  /**
   * Answers the decision `decision` of one of the runs the App started,
   * once the person confirmed it in the page's own dialog.
   */
  decide: (run: string, decision: string, answer: unknown) => Promise<unknown>;
  /**
   * Opens `url` through the App's links resource `resource`, once core
   * allowed it and the person asked for it (the page's link channel);
   * resolves once it is open.
   */
  openLink: (resource: string, url: string) => Promise<void>;
  /**
   * Saves file `file` of the App's files resource `resource` to the
   * person's device, once the person asked for it with a click in the
   * frame: one save for each click. Resolves once the page handed it to
   * the browser; refused with core's refusal or the page's, in the
   * person's words. Once core refused it at its address, which the
   * page's hidden frame follows with the frame's cookie, the page has the
   * frame renew that cookie (`renewal`), then follows the address once
   * more.
   */
  save: (resource: string, file: string) => Promise<void>;
  /**
   * Once per frame: what renews its cookie, which the page calls once core
   * refused a save at its address (`save`).
   */
  renewal: (renew: () => Promise<void>) => void;
  /**
   * A key that renews the frame's cookie at its App's address for the
   * person signed in on the page now (core's apps/pages/address-route.ts
   * `renewResponse`), which the frame posts there: good only with the
   * frame's own cookie of the same person.
   */
  renew: () => Promise<string>;
  /**
   * Holds the page's heartbeat on its connection to core while a call
   * waits on the frame's own socket (frame-link.ts): `onDropped` is
   * called once the page finds core no longer answers, as a socket that
   * died without saying so, so the frame lets go of its own too. One hold
   * at a time, until `letGo`.
   */
  keepAlive: (onDropped: () => void) => void;
  /** Lets go of the hold `keepAlive` took. */
  letGo: () => void;
  /**
   * What core's refusal with `code` (its `message` as core said it, and
   * for a tool that failed, what its service answered: `output`) reads as
   * in the person's language: the page's words for it.
   */
  words: (code: string, message: string, output?: string) => Promise<string>;
  /**
   * How a call, live query or stream the frame asked of its App went
   * (`FrameCall`): what the page says over an App none of whose calls
   * worked, and, of an App's preview, when its test data may have changed
   * or the person lost the App.
   */
  called: (call: FrameCall) => void;
  /**
   * An App's preview frame alone: it ran into a problem of `kind`;
   * answers the build of the draft's page code it runs now, which its
   * report names.
   */
  reported: (kind: PageProblem["kind"]) => Promise<PreviewAt>;
  /**
   * An App's card picture's frame alone: a made-up answer of the query
   * `request` reads (as `PageFrameApi.call` takes one), which Grasp's page
   * had written for the picture. The picture's frame reaches nothing of
   * its App's.
   */
  sample: (request: string) => Promise<unknown>;
  /**
   * Where in the App the frame opens: the route, search and hash the page
   * carries in its own address (`/tasks/12?tab=notes`), `/` for none.
   */
  location: () => Promise<string>;
  /**
   * Tells the page the router went to `href`, a new entry (`push`) or in
   * place of the current one, for the page to carry in its own address.
   */
  navigated: (href: string, push: boolean) => void;
  /**
   * Calls `onLocation` with where the page's own address says the App is,
   * whenever it changes without the frame asking (back, forward, a link of
   * the host's): the router follows it.
   */
  follow: (onLocation: (href: string) => void) => void;
  /**
   * Whether a form of the page holds unsaved edits or a submission whose
   * outcome isn't known: the page confirms once before leaving the page.
   */
  leaveGuard: (guarded: boolean) => void;
  /**
   * An App's preview frame alone (preview-runtime.ts): hands the page
   * the frame's receiver of its draft's updates, which the page calls
   * with each version of the page in turn. Once per frame; a live
   * page's page never calls it.
   */
  refresh: (onLoad: (load: PreviewLoad) => Promise<PreviewApplied>) => void;
  /**
   * An App's editable preview frame alone: asks Grasp's page to open a
   * fresh preview frame once this frame's build is out of date
   * (`app.preview_outdated`) and the person clicked Try again. Ignored
   * on a live page, on a read-only preview, or without the person's click.
   */
  reopen: () => void;
}

/**
 * A version of an App's preview's pages for its frame to import: the
 * address of their route tree's module among the frame's own (core's
 * apps/pages/frame/document.ts), and the CSS of that version.
 */
export interface PreviewLoad {
  /** The address of the route tree's module. */
  entry: string;
  /**
   * Which evaluation of the frame's modules to import it in: from 1 on,
   * every module is evaluated afresh, once, as in no frame before, so
   * code the frame ran before registers anew with Refresh.
   */
  visit: number;
  css: string;
}

/**
 * What the frame says of a version: `applied` (its pages show it),
 * `failed` (it didn't evaluate: the pages show what they showed),
 * `broken` (it evaluated, and failed to render), `reset` (React Fast
 * Refresh can't go on in this frame: it needs a fresh start) or `refused`
 * (not a version as the page sends one).
 */
export type PreviewApplied =
  | "applied"
  | "failed"
  | "broken"
  | "reset"
  | "refused";

let connected: RpcStub<PageBridge> | undefined;

/** The page's bridge, once the frame has connected. */
export const bridge = (): RpcStub<PageBridge> => {
  if (!connected) {
    throw new Error("The page isn't connected to its page yet.");
  }
  return connected;
};

/**
 * Connects the frame to the page's bridge over `port`, each message as
 * text, which the page holds to a size (@grasp-os/shared/page-port).
 */
export const connectBridge = (port: MessagePort): RpcStub<PageBridge> => {
  connected = new RpcSession<PageBridge>(portTransport(port)).getRemoteMain();
  return connected;
};
