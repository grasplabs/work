// The names and lists the frame's bootstrap (core's frame/bootstrap.ts)
// shares with core and the frontend, which page-limits.ts re-exports:
// constants alone, importing nothing, so the bootstrap's bundle holds
// nothing else.

/**
 * Where a frame's document, handed its key by Grasp's page, enters its
 * App's address: core sets the frame's cookie there (core's
 * apps/pages/address-route.ts).
 */
export const pageEnterPath = "/_grasp/enter";

/**
 * Where a frame's document, once it forgot what the address kept for
 * someone else, finishes entering its App's address: core sets the
 * frame's cookie only there (core's apps/pages/address-route.ts).
 */
export const pageEnteredPath = "/_grasp/entered";

/**
 * The WebRTC interfaces that open a peer connection: the one way out of a
 * page's frame its policy doesn't close (core's http/security-headers.ts).
 * The compiler refuses them in a page (no-peer-connections), and the
 * frame's bootstrap takes them away before the page's code runs (core's
 * frame/bootstrap.ts).
 */
export const pagePeerInterfaces: readonly string[] = [
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "mozRTCPeerConnection",
  "RTCDataChannel",
  "RTCIceTransport",
  "RTCDtlsTransport",
  "RTCSctpTransport",
];

/**
 * Elements that hold a document of their own, and with it a realm with
 * its own WebRTC and network: refused in a page, as
 * `pagePeerInterfaces` are, by their local names.
 */
export const pageNestedDocuments: readonly string[] = [
  "iframe",
  "frame",
  "object",
  "embed",
  "fencedframe",
  "portal",
];

/** The interfaces of `pageNestedDocuments`, as a browser names them. */
export const pageNestedInterfaces: readonly string[] = [
  "HTMLIFrameElement",
  "HTMLFrameElement",
  "HTMLObjectElement",
  "HTMLEmbedElement",
  "HTMLFencedFrameElement",
  "HTMLPortalElement",
];

/**
 * The attribute that marks the `<style>` the frame's bootstrap puts the
 * page's CSS in (core's frame/bootstrap.ts): the one a preview's update
 * replaces (the runtime's preview-runtime.ts), never a `<style>` a
 * library of the page put in `<head>`.
 */
export const pageStyleAttribute = "data-grasp-page";

/**
 * What the frame posts to the page once it listens for its page:
 * `{ type, load, supported }`, with the `load` its address carried, so the
 * page can tell this load of the frame from an earlier one, and whether
 * the browser can run a page at all.
 */
export const pageFrameReady = "grasp:page-ready";

/**
 * What the page posts the frame to start the page: `{ type, load,
 * artifact, generation, key }`, with two ports (its bridge to the page,
 * the person's acts), or, for a preview's build started for an App's
 * card picture, three (the third that picture's: the web app's
 * page-picture.ts), whose clock then stands at {@link pictureMoment}.
 * The frame's document holds the page's code already (core's
 * apps/pages/frame/document.ts), for the build its address named; it starts
 * only if `artifact` is that build.
 */
export const pageFrameMessage = "grasp:page";

/**
 * Where a card picture's frame stands its clock, so every picture shows
 * the same moment (core's frame/bootstrap.ts).
 */
export const pictureMoment = Date.UTC(2026, 2, 16, 9, 30);

/**
 * What the page asks a frame after a `load` of it (a link to a part of the
 * document fires one in WebKit): `{ type, load }`. Only the frame's own
 * document, still the one the page started, answers, with
 * `pageFramePong` and the same `load` (core's apps/pages/frame/document.ts);
 * a frame sent to another document doesn't, and the page stops it.
 */
export const pageFramePing = "grasp:page-ping";

/** The frame's answer to `pageFramePing`: `{ type, load }`. */
export const pageFramePong = "grasp:page-pong";

/**
 * What a frame's document tells the page, `{ type, load }`, when its App's
 * address didn't let it in with the key the page handed it (core's
 * apps/pages/address-route.ts): a key past its minute, as in a tab long in the
 * background, a person who may no longer open the App, or a failure. The
 * page stops the frame at once, and the person may try again.
 */
export const pageFrameNotEntered = "grasp:page-not-entered";

/**
 * What an App's address's page that forgets tells the page, once it
 * forgot what the address kept, or held nothing to forget (core's
 * apps/pages/address-route.ts).
 */
export const pageFrameForgotten = "grasp:app-forgotten";
