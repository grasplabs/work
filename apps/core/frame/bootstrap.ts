import {
  pageEnterPath,
  pageEnteredPath,
  pageFrameForgotten,
  pageFrameMessage,
  pageFrameNotEntered,
  pageFramePing,
  pageFramePong,
  pageFrameReady,
  pageNestedDocuments,
  pageNestedInterfaces,
  pagePeerInterfaces,
  pageStyleAttribute,
  pictureMoment,
} from "@grasp-os/shared/page-frame-names";

/* oxlint-disable typescript/unbound-method, typescript/prefer-for-of, eslint/prefer-destructuring -- every browser method is taken unbound as this script starts and called through the `apply` taken then, arrays are read by index, and promises go on by the `then` taken then (`onSettled`), never `await`: a method, `Function.prototype.call`, an array's iterator and a promise's `then` are the page's, or another frame's of this address, to replace by then (see the top) */

// The script that starts an App's page in its frame, before any code of
// the page's (core's page-frame.ts serves it, inline, in every frame's
// document and in the App's address's page that forgets): checked as
// TypeScript, and bundled by core's build into one function expression
// called at once (build-frame-bootstrap.ts), so none of what it keeps is
// a binding of the window's global scope. What core says of the document
// it reads from the document's `#page` JSON, once.
//
// The page's code shares this realm and runs after it. So every
// intrinsic it uses once the page runs is taken as it starts and called
// through `Reflect.apply`, never read again through a prototype or a
// global the page's code could fill; arrays are walked by index, never
// by an iterator the page could replace; and descriptors are made with
// no prototype. Once the page runs, nothing here reads what a page's
// code may have put on `Object.prototype` or `Array.prototype`.
//

// It also tells the page each time the person acts in this
// frame, on the one port the page's bridge runs over: the page counts a
// page's navigation, a save or a link as the person's only on such an
// act (frame-acts.ts), never on activation the frame may have focused
// itself into. The page's code shares this realm, so what reports runs
// before any of it, and keeps what it needs where that code never
// reaches:
// - the port the page handed, and the intrinsics it reports, relays and
//   listens with, are taken as this script starts, before any module
//   loads, and held in its closure only, never on a global or a
//   prototype; patching `MessagePort.prototype` or
//   `EventTarget.prototype` later changes nothing here;
// - the page's code gets a port of a channel of this script's own
//   (`relayed`), never the page's: this script passes on each text, and
//   the end of the session (`null`), both ways, and nothing else; out at
//   once, by that port's own `postMessage`, so no hop through the channel
//   puts a message behind an act made after it. So an act is the one
//   message on the page's port that isn't text (`true`), which only this
//   script posts, and an act reaches the page before anything the page's
//   code sent after it: one port delivers in the order its messages were
//   posted;
// - its listeners are the window's first, in the capture phase, so no
//   listener of the page's runs before them or stops them;
// - it reads only an event the browser made (`isTrusted`, each event's
//   own property that no script can redefine, read before anything
//   else of the event), never one a script dispatched.
//
// The rule, with no state about presses: an act is a trusted `click` of
// the primary button, which a mouse, a tap, Enter or Space on a control
// and assistive technology all make; nothing else is. At most one a
// task: a label's click and the click it passes on to its control are
// one, the second dropped until the next press, a key's release (a held
// Space clicks in its `keyup`'s task) or a message of this script's own
// channel says the task is over (a task, not a microtask, which runs
// between the two). None for a key's repeat: a held Enter clicks in the
// task of each repeating `keydown`, which takes that task's click as a
// click does. Every trusted `pointerdown` and `keydown`, of any button or
// key, posts `false`, which drops an act not yet spent: an old act never
// outlives new input, and a click's own press goes before it.
// What the frame sends once its own activation has ended (which this
// script reads with the getter taken at start, in the frame's own order)
// goes after `false` too: a save or a link asked long after its click
// pays with none. So a save or a link is asked in a click's handler; one
// asked on a press alone gets no act (a link asks the person first). The
// report carries nothing: what counts is that it came over this port as
// no text, which only this script posts. The page's own port and the
// page's window are its own to post on, and the page reads no act from
// them.
//
// It also keeps the page from making a document of its own, before any
// of the page's code runs. A nested document, even an empty
// `about:blank` one, which `frame-src 'none'` doesn't stop, is a realm
// with its own WebRTC (a peer connection to a TURN server is a way out no
// policy closes, security-headers.ts) and its own network. The frame's
// policy makes every sink of the HTML parser (`innerHTML`,
// `insertAdjacentHTML`, `DOMParser`, `document.write`, `srcdoc`, …) take
// a string only through the one Trusted Types policy it allows,
// `default`, which this script makes, and this script closes what is
// left, so a page can't create a nested realm:
// - It checks that the browser enforces Trusted Types first, by giving a
//   detached element's `innerHTML` a string before any policy exists: a
//   browser that takes it would parse a page's markup, nested documents
//   and all, so the page isn't started there, and the page says the
//   browser is too old.
// - Then it makes the `default` policy, before any of the page's code
//   runs. The frame's policy names no other, and a second `default` is
//   refused, so the page can neither make a policy of its own nor replace
//   this one; it can only call it (`trustedTypes.defaultPolicy`), which
//   checks the same. The browser hands it each string as a sink takes it,
//   already converted, and parses exactly what it returns: the same
//   string, or nothing (a refusal, a `TypeError`). It never rewrites one,
//   so the browser parses the very string it checked. A sanitiser that
//   parses, cleans and writes markup out again hands the browser a second
//   string, parsed in another context, the way mutation XSS gets past
//   one; and one that runs in this realm runs on DOM methods the page's
//   code can redefine first (DOMPurify, once a page redefines
//   `Element.prototype.innerHTML`'s getter, returns markup of the page's
//   choosing).
// - It lets markup through unless a tag in it is named in
//   `markupRefused`: every element that holds a document of its own,
//   `frameset` (which holds frames), `link` (an address the parser sets,
//   past the locks on `href` below), `meta` (a refresh navigates) and
//   `base`; or it declares an XML entity. The HTML and XML parsers make
//   an element only from a tag, `<`, perhaps `/`, then a name up to
//   whitespace, `/` or `>`, lowercased in ASCII alone, with no reference
//   ever decoded in it; the tree builder renames only `image` and SVG's
//   and MathML's own cases, none of them to a refused name. So every such
//   name is read here as the parsers read it, and refused, each part of
//   a prefixed XML name (`x:iframe`) on its own. A control character ends
//   a name here too: WebKit's XML parser ends one at any but NUL
//   (`<embed\x01/>` is an embed there), and no engine joins a name
//   across one (every character, in each engine's HTML and XML parsers,
//   measured December 2026). XML builds markup out of references only
//   through an entity declared in the document (`<!ENTITY`; a browser
//   fetches no outside one), so a string declaring one is refused. A
//   string that merely mentions such a tag (in a comment, an attribute)
//   is refused as well; charts, styles and SVG name none.
// - Script addresses pass only from `blob:`: what a worker starts from,
//   under the App's own origin, whose storage no other App reaches
//   (security-headers.ts says why not `data:`). For a script element,
//   `script-src` refuses it still. The policy makes no script from a
//   string, so `eval`, `new Function` and a timer's string are refused by
//   Trusted Types as well as by `script-src`. A worker has no such
//   policy, as it has none of this script: there the frame's policy alone
//   decides,
//   which refuses every string to a sink until the worker makes its own
//   `default`, and then `script-src` and `worker-src` still do.
// - Each WebRTC interface becomes an undefined, non-configurable property
//   of the window, so no script gets it back there.
// - `createElement`, `createElementNS` and `createDocument` convert their
//   arguments once, call the browser's own, and refuse what came out when
//   it is a nested document by its local name or its interface, read with
//   getters taken at start: a namespace prefix (`x:iframe`), a name whose
//   `toString` answers differently each time, or a customized built-in
//   all end there.
// - The nested documents' interfaces are taken at start and replaced
//   with stand-ins that construct nothing (React reads
//   `window.HTMLIFrameElement` with `instanceof`, which they still
//   answer): no class can extend them. `XSLTProcessor`, which makes
//   markup into nodes without the parser, is gone.
// - `document.execCommand("insertHTML")` is refused, and so is the
//   Sanitizer API (`setHTML` on an element or a shadow root,
//   `Document.parseHTML`), which builds elements with a parser of its own
//   that Trusted Types doesn't govern, and whose configuration can be
//   widened to make a `<link>` with an address; `Document.parseHTMLUnsafe`
//   too, whatever Trusted Types does with it.
// - An element's `contentWindow` and `contentDocument` answer null.
// - `document.open`, `write` and `writeln` are refused: opening the
//   document again clears every listener of the document and the
//   window, these guards' among them, and Trusted Types covers only the
//   markup `write` takes, not an `open()` with none. Nothing else a
//   script can do resets them in place: a navigation leaves the page's
//   code behind (and the page stops a frame that leaves), and reloading
//   runs this script again.
// - Nor can a `<link>` it makes have an address: a `preconnect` opens a
//   connection to whatever address it names, a lookup and a handshake
//   that carry the name out, which neither this policy nor
//   `X-DNS-Prefetch-Control` governs. Making a link stays allowed, as
//   the kit's module loader makes one as it loads, only to ask which
//   `rel` the browser supports; giving one an `href` is refused, by
//   its property and every way an attribute is set, so a link connects
//   nowhere. Pages style with the kit, and load nothing a link would.
// - Markup pasted or dropped never becomes nodes: the window's first
//   capturing listener cancels the browser's own handling of every
//   `paste` and `drop`, before anything about it is read, so it holds
//   whatever the event says it carries. It asks neither where nor what:
//   at the window, an event from inside a shadow root names its host,
//   and WebKit pasted markup that a check of the event's types let
//   through. A paste's plain text is inserted instead, into whatever
//   has focus (nothing, when nothing editable does), so a page's
//   fields take text, formatting dropped; a drop inserts nothing. The
//   page's own listeners still hear both, and read their files. The
//   text goes in only after the page's listeners on its elements, from
//   a bubbling listener on the window, and not at all when the page
//   cancelled the paste itself (its own `preventDefault`, as a field that
//   splits pasted tags calls, or `returnValue = false`) or stopped it on the
//   way: a page that handles a paste gets the text once, its way. To the
//   page,
//   both events look as the browser handed them: not cancelled until it
//   cancels them itself (`defaultPrevented`). A paste listener the
//   page puts on the window itself comes after the insertion, and
//   cancelling there is too late for it. A dropped file reaches a file
//   field only through the field's own drop handler (the kit's has one).
// - No link is followed, here or in a new tab. A sandboxed frame opens
//   no new tab, but WebKit looked up and connected to the host of a
//   clicked link to one before refusing it (one connection, no request:
//   a host name of the page's choosing carries data out), and Chromium
//   and Firefox opened links on a middle, Command or Shift click. So the
//   window's first capturing listeners cancel, and show the page as not
//   cancelled (as a paste; cancelling can't be undone):
//   - every `auxclick`: no click but the primary one has a default
//     action a page needs (middle-click scrolling and the context menu are
//     other events);
//   - every `click` whose path holds what a browser may follow: an `a`
//     or `area`, an SVG `use` (its copy, which may hold a link, sits in
//     a closed shadow root of the browser's own, out of the path), any
//     MathML element (Firefox follows MathML's `href`), or any element
//     with an `href` attribute, in no namespace or XLink's; whatever its
//     target: markup sets one past any setter, a `<base>` made by script
//     sets one, a target holding a newline and a "<" reads as `_blank`,
//     and the page can change any of them while the click is on its way;
//   - every `click` with Control, Command, Shift or Alt held whose path
//     holds no form control (`input`, `textarea`, `select`, `option`,
//     `button`, `label`), so a kind of link not listed here opens no tab
//     either, while Shift and Command clicks in forms work.
//   For the path to hold every link the page makes, every shadow root is
//   open (one asked for closed too) and `setHTMLUnsafe` takes no markup
//   that declares one. A click script makes that passes such an element
//   where these listeners can't cancel it (one that can't be cancelled,
//   or won't reach the document: an element not in it, which WebKit
//   follows too, or an event kept inside a shadow root) isn't dispatched,
//   and `click()` and `dispatchEvent` answer as for a cancelled click.
//   One click is saved all the same, though cancelled here: of a file the
//   page made itself, as a chart's "save as image" or a table's "export to
//   CSV" saves one (`downloadOf`). It is an HTML `a` with a `download`
//   attribute whose `href` attribute, as written (no `<base>`, which the
//   frame refuses, nor a getter's answer), is an address the page made of a
//   file (`URL.createObjectURL`, which this script keeps the file of until
//   the page lets go of it: never `data:`, `javascript:`, `http:` or another
//   document's `blob:`), no larger than core lets an App's file be and its
//   name no longer, with no target but `_self`, no key held, and the
//   person's own click or one made while the person acts in the frame itself
//   (its transient activation, after a press, key or click in it since it
//   last lost the focus: Chromium counts an act on Grasp's page, one site
//   with the frame, as one in the frame too): one file for each primary
//   click of the person's (`canSave`), so no page saves again and again
//   while a click's activation lasts. The frame itself downloads nothing (no
//   `allow-downloads`), and Firefox and WebKit would follow such a link as a
//   load of the frame, which Grasp's page's `frame-src` refuses: so the
//   file, read as the click starts, goes to Grasp's page a task later, once
//   the page's own listeners heard the click, and only if none cancelled it,
//   as a browser would follow it. Grasp's page saves it for the person's act
//   in the frame, one file for one act, as it saves the App's, as plain
//   bytes under the page's name made safe (the frontend's page-saves.ts).
//   Nothing the page changes on the click's way changes what is saved, and
//   it may let go of the address (`URL.revokeObjectURL`) as soon as its
//   `click()` returns, as many do. One a script click passes where these
//   listeners can't cancel it goes as it is made. The bytes are the page's,
//   which it could show anyway. A link to a part of
//   this document still scrolls there and moves focus as a browser does (to
//   the part if it takes focus, else away, with the selection at the part,
//   where Chromium and Firefox start the next Tab), found as a browser finds
//   it (an id, else an `a` by name, as written and then decoded; SVG's
//   `xlink:href` too), from a bubbling listener on the window unless the
//   page cancelled the click, without changing the frame's address: WebKit
//   counts that as a load of the frame, which the page stops. So a page
//   routes with its router (memory history), never by the address's
//   fragment. A form with a target sends nothing (`form-action 'none'`) and
//   `window.open` opens nothing (no `allow-popups`). A person can still open
//   a link they see from the browser's own menu, as they can copy its
//   address, or drag one out.
//   In the code: a script click's way is walked as the browser takes it
//   (a node's slot, else its parent node, else a shadow root's host when
//   the event crosses), and `dispatchEvent` answers `false` for a
//   cancelable click it doesn't dispatch, `true` for one that isn't.
//
// What the page's code writes on the clipboard (`navigator.clipboard`, a
// copy or a cut by `execCommand`), it writes only while the person acts in
// the frame itself, as a download: a copy behind a click, as the kit's
// code block's button makes. Grasp's page delegates the frame writing
// alone (`allow="clipboard-write"`, the frontend's page-frame.tsx), and
// the page's code reads the clipboard by no way at all (`readText`,
// `read`, a paste by `execCommand`), as Firefox, which doesn't heed the
// delegation, would let it. What the person pastes, they paste. A copy
// can carry what the person doesn't see, but only where they paste it
// themselves (page-delivery.ts).
//
// All of it is one closure, so nothing it keeps is reachable from the
// page's code: core's build bundles this module into one function
// called at once (build-frame-bootstrap.ts), with nothing outside it. A
// classic script's top-level `const` is a binding of the realm's global
// scope, which every later script and module resolves a free name
// against (a page's `declare const createElement` compiles away and then
// reads it): the browser's own methods kept there would
// hand the page a way past every lock. Inside the closure they exist
// only for the wrappers that use them. That, the locks being
// non-configurable, and the frame's policy are the boundary. The
// pages' lint rules against WebRTC (@grasp-os/compiler's page-rules.ts)
// only tell an author early; they read source, which a page can always
// spell some other way, and nothing relies on them.

/**
 * What core said of this document (page-frame.ts): of the App's address's
 * page that forgets, only that, and Grasp's origin to tell.
 */
interface ForgetConfig {
  readonly forget: true;
  readonly host: string;
}

/** What core said of a frame's document (page-frame.ts `pageFrameResponse`). */
interface FrameConfig {
  readonly forget?: undefined;
  /** Grasp's own origin, the only one this document talks to. */
  readonly host: string;
  readonly artifact: string;
  readonly entry: string;
  readonly runtime: string;
  readonly css: string;
  readonly preview: boolean;
  readonly entered: boolean;
  readonly binding?: string;
  readonly mark: string;
  readonly build?: string;
  readonly preload: readonly { address: string; integrity: string }[];
  /** A file the page made itself, as Grasp's page saves it (`downloadOf`). */
  readonly madeFiles: MadeFileLimits;
}

/** How large a file the page made may be, and how long its name. */
interface MadeFileLimits {
  readonly bytes: number;
  readonly nameLength: number;
}

/** Trusted Types, which TypeScript's DOM types don't declare yet. */
declare const trustedTypes: {
  createPolicy: (
    name: string,
    rules: {
      readonly __proto__: null;
      createHTML: (text: string) => string | null;
      createScriptURL: (address: string) => string | null;
    }
  ) => unknown;
};

/** Where a page starts, as the runtime names it with each mount. */
interface FrameStart {
  load: string | null;
  artifact: string;
  generation: unknown;
  host: string;
}

/** The kit's page runtime (@grasp-os/runtime's page-runtime.ts, preview-runtime.ts). */
interface FrameRuntime {
  runPage: (
    port: MessagePort,
    entry: string,
    start: FrameStart,
    build: string | undefined,
    picture?: MessagePort
  ) => Promise<void>;
}

/** A file the page made, for Grasp's page to save (`downloadOf`). */
interface Download {
  readonly file: Blob;
  readonly name: string;
}

// Core's own links, which asked for the build's modules as the document
// was read, go before any code of the page's runs: none is left with an
// address for the page to point elsewhere. Their modules still load.
for (const link of document.querySelectorAll('link[rel="modulepreload"]')) {
  link.remove();
}

const { apply, construct } = Reflect;

/** Whether this browser enforces Trusted Types: one that parsed this string doesn't. */
const trustedTypesEnforced = ((): boolean => {
  try {
    document.createElement("div").innerHTML = "<b></b>";
    return false;
  } catch {
    return true;
  }
})();

// Descriptors with no prototype: `Object.defineProperty` reads `get`,
// `set` and `writable` through one, which the page's code can fill.
// Taken now, as the other intrinsics: `relayed` locks after the start.
/** A descriptor with no prototype, which `define` reads only its own fields of. */
interface Bare extends PropertyDescriptor {
  readonly __proto__: null;
}
const define: (target: object, name: PropertyKey, descriptor: Bare) => unknown =
  Object.defineProperty;
const describe = Object.getOwnPropertyDescriptor;

/** Makes `name` of `target` what `descriptor` says, for good, unless it is already. */
const lock = (
  target: object,
  name: PropertyKey,
  descriptor: PropertyDescriptor
): void => {
  if (describe(target, name)?.configurable !== false) {
    define(target, name, {
      __proto__: null,
      ...descriptor,
      enumerable: false,
      configurable: false,
    });
  }
};

/**
 * The browser's own getter of `name` on `owner`, taken now, called on
 * whatever it is handed: the browser throws for a receiver of the wrong
 * kind.
 */
const getterOf = <Owner, Key extends keyof Owner>(
  owner: Owner,
  name: Key
): ((self: unknown) => Owner[Key]) => {
  const get: (() => unknown) | undefined = describe(owner, name)?.get;
  if (get === undefined) {
    throw new TypeError(`The browser has no getter of ${String(name)}.`);
  }
  // SAFETY: the browser's own getter of `name` answers what `Owner` declares.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return (self) => apply(get, self, []) as Owner[Key];
};

/**
 * `method`, typed as the browser takes it: any arguments, each of which
 * it converts or refuses itself, as WebIDL says. The locks hand on what
 * the page passed, converted only where they read it.
 */
const loose = <Result>(
  method: (...args: never[]) => Result
): ((...args: unknown[]) => Result) =>
  // SAFETY: a platform method takes any value for each argument.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  method as (...args: unknown[]) => Result;

// oxlint-disable-next-line promise/spec-only -- `then` itself, the standard's own
const promiseThen = Promise.prototype.then;
/**
 * Calls `fulfilled` with what `promise` fulfils with, or `rejected` with
 * why it rejects, by the browser's own `then`, taken as this script
 * starts. Nothing of `Promise`'s is read on the way: with an own
 * `constructor` of nothing on `promise`, `then` makes the promise it
 * answers as `Promise` itself, not as `Promise[Symbol.species]` or
 * `Promise.prototype.constructor`, which another frame of this address
 * could have replaced; and as neither callback answers anything, that
 * promise settles without reading a `then` of anything either. A promise
 * the browser resolved with an object read that object's `then` already
 * (`postJson` takes none so).
 */
const onSettled = <Value>(
  promise: Promise<Value>,
  fulfilled: (value: Value) => void,
  rejected: (reason: unknown) => void
): void => {
  define(promise, "constructor", { __proto__: null, value: undefined });
  apply(promiseThen, promise, [
    (value: Value): void => {
      fulfilled(value);
    },
    (reason: unknown): void => {
      rejected(reason);
    },
  ]);
};

for (const name of pagePeerInterfaces) {
  lock(window, name, { value: undefined, writable: false });
}
// No cookie of the page's own: one script writes could be set for the
// whole domain the Apps' addresses share, and reach every App's.
lock(Document.prototype, "cookie", {
  get: () => "",
  set: () => {
    // Kept nowhere.
  },
});
lock(window, "cookieStore", { value: undefined, writable: false });
// No service worker either: one would keep answering for the App's
// address after the App changed (core answers it no script anyway).
// oxlint-disable-next-line unicorn/no-useless-undefined -- what a browser without them answers
lock(Navigator.prototype, "serviceWorker", { get: () => undefined });
const refusedNames = new Set(pageNestedDocuments);
/** Each nested document's interface: its name, itself and its prototype. */
const nestedInterfaces = pageNestedInterfaces.flatMap(
  (name): [string, object, object][] => {
    const found: unknown = describe(window, name)?.value;
    const prototype: unknown =
      typeof found === "function" ? describe(found, "prototype")?.value : null;
    return typeof found === "function" &&
      typeof prototype === "object" &&
      prototype !== null
      ? [[name, found, prototype]]
      : [];
  }
);
const localNameOf = getterOf(Element.prototype, "localName");
const rootOf = getterOf(Document.prototype, "documentElement");
// Every intrinsic the locks use at call time is taken now: the page's
// code may replace `String`, `Set.prototype.has` or `Array.prototype.some`.
const toText = String;
const toLower = String.prototype.toLowerCase;
const hasInstance = Function.prototype[Symbol.hasInstance];
const { has } = Set.prototype;
const some: (
  this: unknown,
  predicate: (entry: [string, object, object]) => boolean
) => boolean = Array.prototype.some;
const Refusal = DOMException;
/** Whether `node` is an element that holds a document of its own. */
const isRefused = (node: unknown): boolean =>
  node !== null &&
  typeof node === "object" &&
  (apply(has, refusedNames, [apply(toLower, toText(localNameOf(node)), [])]) ||
    apply(some, nestedInterfaces, [
      (entry: [string, object, object]) => apply(hasInstance, entry[1], [node]),
    ]));
const codeAt = String.prototype.charCodeAt;
const fromCode = String.fromCodePoint;
const { startsWith } = String.prototype;
const markupRefused = new Set([
  ...pageNestedDocuments,
  "frameset",
  "link",
  "meta",
  "base",
]);
const less = 60;
const greater = 62;
const slash = 47;
const colon = 58;
/**
 * Whether `text` names no refused tag: each name a tag of it could have,
 * read as the parsers read it, from a "<" (and an end tag's "/") to a
 * space or control character, "/", ">" or the next "<", each part of a
 * prefixed name on its own.
 */
const markupAllowed = (text: string): boolean => {
  for (let at = 0; at < text.length; at += 1) {
    if (apply(codeAt, text, [at]) !== less) {
      continue;
    }
    let part = "";
    for (let next = at + 1; ; next += 1) {
      const code = next < text.length ? apply(codeAt, text, [next]) : greater;
      if (
        code <= 32 ||
        code === 127 ||
        code === slash ||
        code === colon ||
        code === less ||
        code === greater
      ) {
        if (
          apply(has, markupRefused, [part]) ||
          apply(startsWith, part, ["!entity"])
        ) {
          return false;
        }
        if (code !== colon && !(code === slash && part === "")) {
          break;
        }
        part = "";
      } else {
        part += fromCode(code >= 65 && code <= 90 ? code + 32 : code);
      }
    }
  }
  return true;
};
if (trustedTypesEnforced) {
  trustedTypes.createPolicy("default", {
    __proto__: null,
    createHTML: (text) => (markupAllowed(text) ? text : null),
    // As `worker-src`: a worker from `blob:` alone.
    createScriptURL: (address) =>
      apply(startsWith, address, ["blob:"]) ? address : null,
  });
}
const refuse = (): never => {
  throw new Refusal(
    "A page makes no nested document, and no link with an address.",
    "NotSupportedError"
  );
};
/** A name as the browser converts it, null and undefined kept. */
const asName = (value: unknown): string | null | undefined =>
  value === null || value === undefined ? value : toText(value);
// oxlint-disable-next-line typescript/no-deprecated -- the method itself, whose deprecated overload is only a type's
const createElement = loose(Document.prototype.createElement);
const createElementNS = loose(Document.prototype.createElementNS);
const createDocument = loose(DOMImplementation.prototype.createDocument);
// oxlint-disable-next-line typescript/no-deprecated -- what a paste inserts its text with, as browsers keep it
const execCommand = loose(Document.prototype.execCommand);
lock(Document.prototype, "createElement", {
  writable: false,
  value: function value(
    this: unknown,
    tag: unknown,
    options: unknown
  ): Element {
    const made = apply(createElement, this, [toText(tag), options]);
    return isRefused(made) ? refuse() : made;
  },
});
lock(Document.prototype, "createElementNS", {
  writable: false,
  value: function value(
    this: unknown,
    namespace: unknown,
    tag: unknown,
    options: unknown
  ): Element {
    const made = apply(createElementNS, this, [
      asName(namespace),
      toText(tag),
      options,
    ]);
    return isRefused(made) ? refuse() : made;
  },
});
lock(DOMImplementation.prototype, "createDocument", {
  writable: false,
  value: function value(
    this: unknown,
    namespace: unknown,
    tag: unknown,
    doctype: unknown
  ): XMLDocument {
    const made = apply(createDocument, this, [
      asName(namespace),
      asName(tag),
      doctype,
    ]);
    return isRefused(rootOf(made)) ? refuse() : made;
  },
});
for (const owner of [Document.prototype, globalThis.HTMLDocument?.prototype]) {
  for (const name of ["open", "write", "writeln"]) {
    if (owner !== undefined && Object.hasOwn(owner, name)) {
      lock(owner, name, { writable: false, value: refuse });
    }
  }
}
for (const [name, found, prototype] of nestedInterfaces) {
  for (const member of ["contentWindow", "contentDocument"]) {
    if (member in prototype) {
      lock(prototype, member, { get: () => null });
    }
  }
  if ("getSVGDocument" in prototype) {
    lock(prototype, "getSVGDocument", { writable: false, value: () => null });
  }
  const standIn = function standIn(): void {
    refuse();
  };
  lock(standIn, Symbol.hasInstance, {
    writable: false,
    value: (node: unknown) => apply(hasInstance, found, [node]),
  });
  lock(window, name, { value: standIn, writable: false });
}
lock(window, "XSLTProcessor", { value: undefined, writable: false });
for (const [owner, name] of [
  [Element.prototype, "setHTML"],
  [ShadowRoot.prototype, "setHTML"],
  [Document, "parseHTML"],
  [Document, "parseHTMLUnsafe"],
] as const) {
  const found: unknown = Reflect.get(owner, name);
  if (typeof found === "function") {
    lock(owner, name, { writable: false, value: refuse });
  }
}
const attrNameOf = getterOf(Attr.prototype, "localName");
const { endsWith } = String.prototype;
/** Whether `node` is a `<link>`. */
const isLink = (node: unknown): boolean =>
  apply(toLower, toText(localNameOf(node)), []) === "link";
/** Whether `name` is an attribute of an address. */
const isAddress = (name: unknown): boolean => {
  const lower = apply(toLower, toText(name), []);
  return lower === "href" || apply(endsWith, lower, [":href"]);
};
// Literal arrays, and a rest array read at its own indexes alone: a
// missing index would read, and its write would call, whatever the page
// put on Array.prototype at that index.
const setAttribute = loose(Element.prototype.setAttribute);
const setAttributeNS = loose(Element.prototype.setAttributeNS);
const toggleAttribute = loose(Element.prototype.toggleAttribute);
lock(Element.prototype, "setAttribute", {
  writable: false,
  value: function value(this: unknown, name: unknown, given: unknown): void {
    const named = toText(name);
    if (isLink(this) && isAddress(named)) {
      refuse();
    }
    apply(setAttribute, this, [named, given]);
  },
});
lock(Element.prototype, "setAttributeNS", {
  writable: false,
  value: function value(
    this: unknown,
    namespace: unknown,
    name: unknown,
    given: unknown
  ): void {
    const named = toText(name);
    if (isLink(this) && isAddress(named)) {
      refuse();
    }
    apply(setAttributeNS, this, [namespace, named, given]);
  },
});
lock(Element.prototype, "toggleAttribute", {
  writable: false,
  value: function value(
    this: unknown,
    name: unknown,
    ...force: unknown[]
  ): boolean {
    const named = toText(name);
    if (isLink(this) && isAddress(named)) {
      refuse();
    }
    // A force left out is not one given as undefined: the browser counts.
    return force.length > 0
      ? apply(toggleAttribute, this, [named, force[0]])
      : apply(toggleAttribute, this, [named]);
  },
});
for (const [owner, name, set] of [
  [
    Element.prototype,
    "setAttributeNode",
    loose(Element.prototype.setAttributeNode),
  ],
  [
    Element.prototype,
    "setAttributeNodeNS",
    loose(Element.prototype.setAttributeNodeNS),
  ],
  [
    NamedNodeMap.prototype,
    "setNamedItem",
    loose(NamedNodeMap.prototype.setNamedItem),
  ],
  [
    NamedNodeMap.prototype,
    "setNamedItemNS",
    loose(NamedNodeMap.prototype.setNamedItemNS),
  ],
] as const) {
  lock(owner, name, {
    writable: false,
    value: function value(this: unknown, attr: unknown): Attr | null {
      if (isAddress(attrNameOf(attr))) {
        refuse();
      }
      return apply(set, this, [attr]);
    },
  });
}
const linkHref = describe(HTMLLinkElement.prototype, "href");
lock(HTMLLinkElement.prototype, "href", { get: linkHref?.get, set: refuse });
const listen = EventTarget.prototype.addEventListener;
const unlisten = EventTarget.prototype.removeEventListener;
const { preventDefault } = Event.prototype;
const { getData } = DataTransfer.prototype;
const clipboardOf = getterOf(ClipboardEvent.prototype, "clipboardData");
const weakAdd = WeakSet.prototype.add;
const weakHas = WeakSet.prototype.has;
// Cancels the browser's own handling of a paste or drop, and shows the
// page the event as if nothing had: its cancelling, by any of the
// event's ways, is recorded for the paste's insertion to read.
const cancelledByPage = new WeakSet<Event>();
/** Whether the page's code cancelled `event`, as `shield` shows it. */
const isCancelled = (event: Event): boolean =>
  apply(weakHas, cancelledByPage, [event]);
const shield = (event: Event): void => {
  apply(preventDefault, event, []);
  const cancel = (): void => {
    apply(weakAdd, cancelledByPage, [event]);
  };
  define(event, "preventDefault", { __proto__: null, value: cancel });
  define(event, "defaultPrevented", {
    __proto__: null,
    get: () => isCancelled(event),
  });
  define(event, "returnValue", {
    __proto__: null,
    get: () => !isCancelled(event),
    set: (value: unknown) => {
      // As WebIDL converts a boolean.
      // oxlint-disable-next-line typescript/strict-boolean-expressions -- any value, as `!` reads it
      if (!value) {
        cancel();
      }
    },
  });
};
apply(listen, window, ["paste", shield, true]);
apply(listen, window, ["drop", shield, true]);
apply(listen, window, [
  "paste",
  (event: ClipboardEvent) => {
    if (isCancelled(event)) {
      return;
    }
    const data = clipboardOf(event);
    const text = data === null ? "" : apply(getData, data, ["text/plain"]);
    // Nothing to insert (an image, a file) replaces no selection either.
    if (text !== "") {
      apply(execCommand, document, ["insertText", false, text]);
    }
  },
  false,
]);
const attachShadow = loose(Element.prototype.attachShadow);
lock(Element.prototype, "attachShadow", {
  writable: false,
  value: function value(this: unknown, init: ShadowRootInit): ShadowRoot {
    return apply(attachShadow, this, [
      { __proto__: null, ...init, mode: "open" },
    ]);
  },
});
const { includes } = String.prototype;
for (const owner of [Element.prototype, ShadowRoot.prototype]) {
  const setUnsafe: unknown = Reflect.get(owner, "setHTMLUnsafe");
  if (typeof setUnsafe !== "function") {
    continue;
  }
  lock(owner, "setHTMLUnsafe", {
    writable: false,
    value: function value(
      this: unknown,
      html: unknown,
      options: unknown
    ): unknown {
      const text = toText(html);
      if (apply(includes, apply(toLower, text, []), ["shadowroot"])) {
        throw new Refusal(
          "A page declares no shadow root in markup.",
          "NotSupportedError"
        );
      }
      return apply(setUnsafe, this, [text, options]);
    },
  });
}
const htmlNamespace = "http://www.w3.org/1999/xhtml";
const mathNamespace = "http://www.w3.org/1998/Math/MathML";
const xlinkNamespace = "http://www.w3.org/1999/xlink";
const namespaceOf = getterOf(Element.prototype, "namespaceURI");
const { hasAttributeNS, getAttribute, getAttributeNS } = Element.prototype;
/** Whether a browser may follow a click on `node` (see the top). */
const followable = (node: unknown): boolean => {
  try {
    const name = apply(toLower, localNameOf(node), []);
    return (
      name === "a" ||
      name === "area" ||
      name === "use" ||
      namespaceOf(node) === mathNamespace ||
      apply(hasAttributeNS, node, [null, "href"]) ||
      apply(hasAttributeNS, node, [xlinkNamespace, "href"])
    );
  } catch {
    return false;
  }
};
const controls = new Set([
  "input",
  "textarea",
  "select",
  "option",
  "button",
  "label",
]);
/** Whether `node` is a form control, whose modified clicks open no tab. */
const isControl = (node: unknown): boolean => {
  try {
    return apply(has, controls, [apply(toLower, localNameOf(node), [])]);
  } catch {
    return false;
  }
};
const pathOf = Event.prototype.composedPath;
/** The first element on `event`'s way a browser may follow, or null. */
const linkOf = (event: Event): EventTarget | null => {
  const path = apply(pathOf, event, []);
  for (let at = 0; at < path.length; at += 1) {
    const node = path[at];
    if (node !== undefined && followable(node)) {
      return node;
    }
  }
  return null;
};
const modifiers = [
  getterOf(MouseEvent.prototype, "ctrlKey"),
  getterOf(MouseEvent.prototype, "metaKey"),
  getterOf(MouseEvent.prototype, "shiftKey"),
  getterOf(MouseEvent.prototype, "altKey"),
];
/** Whether `event` is a click with Control, Command, Shift or Alt held. */
const isModified = (event: Event): boolean => {
  let held = false;
  for (let at = 0; at < modifiers.length; at += 1) {
    try {
      held ||= modifiers[at]?.(event) === true;
    } catch {
      // Not a mouse event: nothing held.
    }
  }
  return held;
};
/** Whether `event` is a modified click whose path holds no form control. */
const opensTab = (event: Event): boolean => {
  if (!isModified(event)) {
    return false;
  }
  const path = apply(pathOf, event, []);
  for (let at = 0; at < path.length; at += 1) {
    if (isControl(path[at])) {
      return false;
    }
  }
  return true;
};
const activation = navigator.userActivation;
const activeNowOf = getterOf(UserActivation.prototype, "isActive");
/** Whether the person acted in this frame a moment ago: its transient activation. */
const activeNow = (): boolean => activeNowOf(activation);
// Whether the person acted in this frame itself, a trusted press, key or
// click in it, since the frame last lost the focus. A browser may count
// an act on Grasp's page as one in the frame too (Chromium, where they
// are one site), so the frame's activation alone could be the person
// opening the page, or acting beside it: what the page saves and copies
// by itself waits for an act in the frame.
let actedHere = false;
// One file the page made for each primary click of the person's in the
// frame (`save`): set by the click, spent by the save, and dropped by
// their next press or key, or the frame losing the focus. So no page
// saves again and again while one click's activation lasts.
let canSave = false;
const targetOf = getterOf(Event.prototype, "target");
const buttonOf = getterOf(MouseEvent.prototype, "button");
const pressedHere = (event: Event): void => {
  if (event.isTrusted) {
    actedHere = true;
    canSave = false;
  }
};
apply(listen, window, ["pointerdown", pressedHere, true]);
apply(listen, window, ["keydown", pressedHere, true]);
apply(listen, window, [
  "click",
  (event: MouseEvent) => {
    if (event.isTrusted) {
      actedHere = true;
      canSave = buttonOf(event) === 0;
    }
  },
  true,
]);
apply(listen, window, [
  "blur",
  (event: Event) => {
    if (event.isTrusted && targetOf(event) === window) {
      actedHere = false;
      canSave = false;
    }
  },
  true,
]);
/** Whether the person acted in this frame itself a moment ago. */
const actingHere = (): boolean => actedHere && activeNow();
// `insertHTML` would write markup past the policy; a copy or a cut writes
// the clipboard, which the page does only while the person acts in the
// frame itself, as with `navigator.clipboard` (below); a paste would read
// it, which the page never does (Firefox runs one, past the delegation's
// `clipboard-write` alone, by its own menu or silently).
lock(Document.prototype, "execCommand", {
  writable: false,
  value: function value(
    this: unknown,
    command: unknown,
    showUI: unknown,
    argument: unknown
  ): boolean {
    const commandName = toText(command);
    const lower = apply(toLower, commandName, []);
    if (lower === "inserthtml") {
      return refuse();
    }
    // `paste`, and WebKit's and Chromium's `pasteAndMatchStyle`,
    // `pasteAsPlainText` and `pasteAsQuotation`.
    if (apply(startsWith, lower, ["paste"])) {
      return false;
    }
    if ((lower === "copy" || lower === "cut") && !actingHere()) {
      return false;
    }
    return apply(execCommand, this, [commandName, showUI, argument]);
  },
});
// The files the page made addresses of (`URL.createObjectURL`), by
// address, until it lets go of one (`revokeObjectURL`), as the browser
// keeps them: what a download link of the page's saves. A `blob:` address
// in a link is one of these, or no file of the page's own.
const made = new Map<string, Blob>();
const mapGet: (this: Map<string, Blob>, address: string) => Blob | undefined =
  Map.prototype.get;
const mapSet = Map.prototype.set;
const mapDelete = Map.prototype.delete;
const sizeOf = getterOf(Blob.prototype, "size");
// What core lets a file the page made be (`FrameConfig.madeFiles`), once the
// page runs: none before.
let madeLimits: MadeFileLimits = { bytes: 0, nameLength: 0 };
const { trim, indexOf } = String.prototype;
const cutText = String.prototype.slice;
/**
 * `address` as the browser's store of addresses reads it: with no space
 * around it, and no fragment.
 */
const madeKey = (address: string): string => {
  const trimmed = apply(trim, address, []);
  const fragment = apply(indexOf, trimmed, ["#"]);
  return fragment === -1 ? trimmed : apply(cutText, trimmed, [0, fragment]);
};
const Addresses = URL;
const { createObjectURL, revokeObjectURL } = URL;
lock(URL, "createObjectURL", {
  writable: false,
  value: function value(this: unknown, object: Blob | MediaSource): string {
    const address = apply(createObjectURL, Addresses, [object]);
    try {
      // A blob's, a file's among them; a media source's isn't saved.
      sizeOf(object);
      apply(mapSet, made, [address, object]);
    } catch {
      // A media source.
    }
    return address;
  },
});
lock(URL, "revokeObjectURL", {
  writable: false,
  value: function value(this: unknown, ...address: [unknown?]): void {
    if (address.length === 0) {
      // Called with nothing, refused as the browser refuses it.
      apply(loose(revokeObjectURL), Addresses, []);
      return;
    }
    const text = toText(address[0]);
    apply(revokeObjectURL, Addresses, [text]);
    apply(mapDelete, made, [madeKey(text)]);
  },
});
/**
 * What a click on `link` saves, when it is a file the page made itself
 * (see the top): an HTML `a` with a `download` attribute, its `href`
 * attribute, as written, an address the page made of a file (`made`),
 * its target none or `_self`, the click with no key held (`event`, none
 * for `click()`), and the person's (`trusted`, a click the browser made)
 * or made while the person acts in the frame, the first since their
 * click (`canSave`). Within the file limits core set (`madeLimits`). Null
 * otherwise.
 */
const downloadOf = (
  link: unknown,
  trusted: boolean,
  event: Event | null
): Download | null => {
  try {
    if (
      localNameOf(link) !== "a" ||
      namespaceOf(link) !== htmlNamespace ||
      (event !== null && isModified(event)) ||
      !canSave ||
      !(trusted || actingHere())
    ) {
      return null;
    }
    const href = apply(getAttribute, link, ["href"]);
    const name = apply(getAttribute, link, ["download"]);
    const target = apply(getAttribute, link, ["target"]);
    const file = href === null ? undefined : apply(mapGet, made, [href]);
    if (
      file === undefined ||
      name === null ||
      sizeOf(file) > madeLimits.bytes ||
      name.length > madeLimits.nameLength ||
      !(
        target === null ||
        target === "" ||
        apply(toLower, target, []) === "_self"
      )
    ) {
      return null;
    }
    return { file, name };
  } catch {
    return null;
  }
};
const { click } = HTMLElement.prototype;
const post = MessagePort.prototype.postMessage;
const startPort = MessagePort.prototype.start;
const Channel = MessageChannel;
const port1Of = getterOf(MessageChannel.prototype, "port1");
const port2Of = getterOf(MessageChannel.prototype, "port2");
const dataOf: (self: unknown) => unknown = getterOf(
  MessageEvent.prototype,
  "data"
);
// Where Grasp's page hears the person's acts in the frame (`reportActs`),
// once the page runs: what the page made goes there to be saved. A task
// after the click it came on, through a channel of this script's own, so
// after that click's act, which a listener of `reportActs` posts as it
// hears the click, after this script's guard below.
// The file, read as the click starts, waits here for that task's end,
// when the page's own listeners have heard the click: one that cancelled
// it (`isCancelled`) saves nothing.
let saves: MessagePort | null = null;
let waiting: {
  readonly download: Download;
  readonly event: Event | null;
} | null = null;
const saveChannel = new Channel();
const saveSender = port1Of(saveChannel);
const saveReceiver = port2Of(saveChannel);
apply(listen, saveReceiver, [
  "message",
  () => {
    const next = waiting;
    waiting = null;
    if (
      next === null ||
      saves === null ||
      (next.event !== null && isCancelled(next.event))
    ) {
      return;
    }
    apply(post, saves, [
      { __proto__: null, save: next.download.file, name: next.download.name },
    ]);
  },
]);
apply(startPort, saveReceiver, []);
/**
 * Hands `download` to Grasp's page, which saves it for the person's act,
 * unless the page cancels the click it came on (`event`, none for a click
 * not dispatched): the click's one save.
 */
const save = (download: Download, event: Event | null): void => {
  canSave = false;
  waiting = { download, event };
  apply(post, saveSender, [null]);
};
apply(listen, window, [
  "click",
  (event: MouseEvent) => {
    const link = linkOf(event);
    if (link === null && !opensTab(event)) {
      return;
    }
    shield(event);
    const download =
      link === null ? null : downloadOf(link, event.isTrusted, event);
    if (download !== null) {
      save(download, event);
    }
  },
  true,
]);
apply(listen, window, ["auxclick", shield, true]);
const byId = Document.prototype.getElementById;
const byName = Document.prototype.getElementsByName;
const itemOf = NodeList.prototype.item;
const lengthOf = getterOf(NodeList.prototype, "length");
const { scrollIntoView } = Element.prototype;
const { scrollTo } = window;
const activeOf = getterOf(Document.prototype, "activeElement");
const focusers = [HTMLElement.prototype.focus, SVGElement.prototype.focus];
const blurrers = [HTMLElement.prototype.blur, SVGElement.prototype.blur];
const selectionOf = window.getSelection;
const { collapse } = Selection.prototype;
/** Calls the first of `methods` that takes `node`. */
const callAny = (
  methods: readonly ((...args: never[]) => void)[],
  node: unknown,
  args: readonly unknown[]
): void => {
  for (let at = 0; at < methods.length; at += 1) {
    try {
      apply(methods[at] ?? refuse, node, args);
      return;
    } catch {
      // Not of its kind: the next.
    }
  }
};
const decode = decodeURIComponent;
/** The part of the document `name` names: by id, else an `a` by name. */
const partNamed = (name: string): Node | null => {
  const found = apply(byId, document, [name]);
  if (found !== null) {
    return found;
  }
  const named = apply(byName, document, [name]);
  for (let at = 0; at < lengthOf(named); at += 1) {
    const node = apply(itemOf, named, [at]);
    if (node !== null && apply(toLower, localNameOf(node), []) === "a") {
      return node;
    }
  }
  return null;
};
apply(listen, window, [
  "click",
  (event: MouseEvent) => {
    const link = linkOf(event);
    const href =
      link === null
        ? null
        : (apply(getAttribute, link, ["href"]) ??
          apply(getAttributeNS, link, [xlinkNamespace, "href"]));
    if (
      href === null ||
      !apply(startsWith, href, ["#"]) ||
      isCancelled(event)
    ) {
      return;
    }
    const fragment = apply(cutText, href, [1]);
    let decoded = fragment;
    try {
      decoded = decode(fragment);
    } catch {
      // Not encoded: as written.
    }
    const part = partNamed(fragment) ?? partNamed(decoded);
    if (part !== null) {
      apply(scrollIntoView, part, []);
      callAny(focusers, part, [{ __proto__: null, preventScroll: true }]);
      if (activeOf(document) !== part) {
        callAny(blurrers, activeOf(document), []);
        const selection = apply(selectionOf, window, []);
        if (selection !== null) {
          apply(collapse, selection, [part, 0]);
        }
      }
    } else if (decoded === "" || apply(toLower, decoded, []) === "top") {
      apply(scrollTo, window, [0, 0]);
    }
  },
  false,
]);
const parents = [
  getterOf(Element.prototype, "assignedSlot"),
  getterOf(Text.prototype, "assignedSlot"),
  getterOf(Node.prototype, "parentNode"),
  getterOf(ShadowRoot.prototype, "host"),
];
/** The next node on a click's way up from `node`, crossing shadow roots if `composed`. */
const parentOf = (node: unknown, composed: boolean): unknown => {
  for (let at = 0; at < (composed ? 4 : 3); at += 1) {
    try {
      const found = parents[at]?.(node);
      if (found !== null && found !== undefined) {
        return found;
      }
    } catch {
      // Not of its kind: the next.
    }
  }
  return null;
};
/**
 * The first element a browser may follow on the way of a click script
 * makes at `node`, when the window's listeners can't cancel it there (it
 * can't be cancelled, or doesn't reach the document); null otherwise.
 */
const unguardedLink = (
  node: unknown,
  cancelable: boolean,
  composed: boolean
): unknown => {
  let link: unknown = null;
  let root = node;
  for (let at = node; at !== null; at = parentOf(at, composed)) {
    if (link === null && followable(at)) {
      link = at;
    }
    root = at;
  }
  return link !== null && (!cancelable || root !== document) ? link : null;
};
lock(HTMLElement.prototype, "click", {
  writable: false,
  value: function value(this: unknown): void {
    const link = unguardedLink(this, true, true);
    if (link === null) {
      apply(click, this, []);
      return;
    }
    // Not dispatched: a file the page made is saved all the same.
    const download = downloadOf(link, false, null);
    if (download !== null) {
      save(download, null);
    }
  },
});
const dispatch = EventTarget.prototype.dispatchEvent;
const typeOf = getterOf(Event.prototype, "type");
const cancelableOf = getterOf(Event.prototype, "cancelable");
const composedOf = getterOf(Event.prototype, "composed");
lock(EventTarget.prototype, "dispatchEvent", {
  writable: false,
  value: function value(this: unknown, event: Event): boolean {
    const type = typeOf(event);
    if (type === "click" || type === "auxclick") {
      const cancelable = cancelableOf(event);
      const link = unguardedLink(this, cancelable, composedOf(event));
      if (link !== null) {
        // Not dispatched: a file the page made is saved all the same, as
        // the click's own action, which went uncancelled.
        const download =
          type === "click" ? downloadOf(link, false, event) : null;
        if (download !== null) {
          save(download, null);
        }
        return download !== null || !cancelable;
      }
    }
    return apply(dispatch, this, [event]);
  },
});
// What the page's code writes on the clipboard, only while the person acts
// in the frame itself (`actingHere`): a copy behind a click. It reads none
// of it: Grasp's page delegates the frame no reading (`clipboard-write`
// alone, page-frame.tsx), which Firefox doesn't heed, reading the page
// what a page of its address wrote, and anything else past its paste menu.
// What the person pastes reaches the page as a paste (above).
// `Clipboard` is a secure context's alone.
const clipboard = "Clipboard" in window ? Clipboard.prototype : undefined;
if (clipboard !== undefined) {
  const { writeText, write } = clipboard;
  const writeRefusal = (): DOMException =>
    new Refusal(
      "A page writes to the clipboard only on the person's click.",
      "NotAllowedError"
    );
  // oxlint-disable-next-line eslint/require-await -- async to answer a rejected promise, as the browser's refusal is, by no `Promise` the page could have replaced
  const refuseRead = async function refuseRead(): Promise<never> {
    throw new Refusal(
      "A page doesn't read the clipboard; the person pastes into it.",
      "NotAllowedError"
    );
  };
  lock(clipboard, "readText", { writable: false, value: refuseRead });
  lock(clipboard, "read", { writable: false, value: refuseRead });
  lock(clipboard, "writeText", {
    writable: false,
    value: async function value(
      this: Clipboard,
      ...text: [unknown?]
    ): Promise<void> {
      if (!actingHere()) {
        throw writeRefusal();
      }
      // Called with nothing, refused as the browser refuses it.
      await apply(
        loose(writeText),
        this,
        text.length === 0 ? [] : [toText(text[0])]
      );
    },
  });
  lock(clipboard, "write", {
    writable: false,
    value: async function value(
      this: Clipboard,
      ...items: [unknown?]
    ): Promise<void> {
      if (!actingHere()) {
        throw writeRefusal();
      }
      // Called with nothing, refused as the browser refuses it.
      await apply(loose(write), this, items.length === 0 ? [] : [items[0]]);
    },
  });
}
const repeatOf = getterOf(KeyboardEvent.prototype, "repeat");
// A message from any window but the page, or the frame's own (which
// libraries post to themselves to schedule work), never reaches the
// page's code: another App's frame on the same page (a side panel)
// could otherwise hand it what it read, for its own App to send on. This
// closes the overt way between two Apps' frames, not every covert one:
// two Apps whose builders collude, shown side by side, can still signal
// through what the tab shares (its history's length, timing). What they
// pass on then still leaves only through the second App's own grants,
// which an admin gave it, each call audited.
const sourceOf = getterOf(MessageEvent.prototype, "source");
const originOf = getterOf(MessageEvent.prototype, "origin");
const portsOf = getterOf(MessageEvent.prototype, "ports");
const stopNow = Event.prototype.stopImmediatePropagation;
const page = parent;
const own = window;
apply(listen, window, [
  "message",
  (event: MessageEvent) => {
    const source = sourceOf(event);
    if (source !== page && source !== own) {
      apply(stopNow, event, []);
    }
  },
  true,
]);
const load = new URLSearchParams(location.search).get("load");
// What core said of this document, read once and taken out of it, with
// the value its open handed this script alone (`binding`, which the
// entry shows): no code of the page's finds it in the document after.
const pageScript = document.querySelector("#page");
// SAFETY: core writes it (page-frame.ts), as `ForgetConfig` or
// `FrameConfig` say.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
const pageConfig = JSON.parse(pageScript?.textContent ?? "") as
  | ForgetConfig
  | FrameConfig;
// Drop its prototype so optional fields (`build`, `binding`, `forget`)
// never fall through to `Object.prototype`.
Object.setPrototypeOf(pageConfig, null);
pageScript?.remove();
// What this tab's last document of the address named its window, which
// the next one reads: never the last person's.
window.name = "";
// Its spent code goes from its own address as well.
const ownAddress = new URL(location.href);
ownAddress.searchParams.delete("code");
history.replaceState(null, "", ownAddress.href);

/** The browser's own getter of the window's `name`, taken now. */
const windowGetterOf = <Name extends keyof Window & string>(
  name: Name
): ((self: Window) => Window[Name] | undefined) => {
  const get = (describe(window, name) ?? describe(Window.prototype, name))?.get;
  return (self) =>
    // SAFETY: the browser's own getter of `name` answers what `Window` declares.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    get === undefined ? undefined : (apply(get, self, []) as Window[Name]);
};
// What `forgetStorage` forgets by, taken now. `caches`, `navigator.storage`
// and their interfaces are a secure context's alone.
const localStorageOf = windowGetterOf("localStorage");
const sessionStorageOf = windowGetterOf("sessionStorage");
const indexedDbOf = windowGetterOf("indexedDB");
const cachesOf = windowGetterOf("caches");
const navigatorOf = windowGetterOf("navigator");
const clearStorage = Storage.prototype.clear;
const { databases, deleteDatabase } = IDBFactory.prototype;
const cacheStorage =
  "CacheStorage" in window ? CacheStorage.prototype : undefined;
const cacheKeys = cacheStorage?.keys;
const cacheDelete = cacheStorage?.delete;
const storageManagerOf = describe(Navigator.prototype, "storage")?.get;
const getDirectory =
  "StorageManager" in window
    ? StorageManager.prototype.getDirectory
    : undefined;
const directory =
  "FileSystemDirectoryHandle" in window
    ? FileSystemDirectoryHandle.prototype
    : undefined;
const directoryKeys = directory?.keys;
const removeEntry = directory?.removeEntry;

/**
 * Forgets what this document's origin kept in this browser (its storage
 * of every kind but cookies, which script can't reach here: app-hosts.ts)
 * and calls `forgot` once it has, each part whether or not the rest
 * could: an App's address before a session not its own runs there
 * (`enter`). By what this script took as it started, arrays read by
 * index, and promises followed by `onSettled`: every part's throw or
 * rejection settles cleanly without hanging the wait. What a browser's
 * promise resolves with (a list of databases or caches, the storage's
 * root and its iterator's next name) still reads `.then`, so a sibling
 * frame poisoning `Object.prototype.then` can make those promises reject
 * early (skipping those parts), and the iterator's `next` is read as it
 * is made, its prototype having no name at start: such a sibling already
 * has direct access to this address's storage anyway, and the server
 * also sends `Clear-Site-Data: "storage"`.
 */
const forgetStorage = (forgot: () => void): void => {
  // The parts not settled yet, this call's own among them till its end.
  let left = 1;
  const settled = (): void => {
    left -= 1;
    if (left === 0) {
      forgot();
    }
  };
  /** Tries `forget`, which calls `done` once it settled; its throw settles it. */
  const part = (forget: (done: () => void) => void): void => {
    left += 1;
    let over = false;
    const done = (): void => {
      if (!over) {
        over = true;
        settled();
      }
    };
    try {
      forget(done);
    } catch {
      done();
    }
  };
  part((done) => {
    apply(clearStorage, localStorageOf(window), []);
    done();
  });
  part((done) => {
    apply(clearStorage, sessionStorageOf(window), []);
    done();
  });
  part((done) => {
    const factory = indexedDbOf(window);
    if (factory === undefined) {
      done();
      return;
    }
    onSettled(
      apply(databases, factory, []),
      (found) => {
        try {
          for (let at = 0; at < found.length; at += 1) {
            const entry = found[at];
            const name: unknown =
              typeof entry === "object" && entry !== null
                ? describe(entry, "name")?.value
                : undefined;
            if (typeof name === "string") {
              // Settles once it is done, refused or blocked by another tab's
              // open connection (which it then waits out).
              part((deleted) => {
                const deleting = apply(deleteDatabase, factory, [name]);
                apply(listen, deleting, ["success", deleted]);
                apply(listen, deleting, ["error", deleted]);
                apply(listen, deleting, ["blocked", deleted]);
              });
            }
          }
        } finally {
          done();
        }
      },
      done
    );
  });
  part((done) => {
    const storage = cachesOf(window);
    if (
      storage === undefined ||
      cacheKeys === undefined ||
      cacheDelete === undefined
    ) {
      done();
      return;
    }
    onSettled(
      apply(cacheKeys, storage, []),
      (names) => {
        try {
          for (let at = 0; at < names.length; at += 1) {
            const name = names[at];
            if (typeof name === "string") {
              part((deleted) => {
                onSettled(
                  apply(cacheDelete, storage, [name]),
                  deleted,
                  deleted
                );
              });
            }
          }
        } finally {
          done();
        }
      },
      done
    );
  });
  part((done) => {
    const navigation = navigatorOf(window);
    if (
      storageManagerOf === undefined ||
      getDirectory === undefined ||
      directoryKeys === undefined ||
      removeEntry === undefined ||
      navigation === undefined
    ) {
      done();
      return;
    }
    // SAFETY: the browser's own getter of `storage` answers its manager.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const manager = apply(storageManagerOf, navigation, []) as StorageManager;
    onSettled(
      apply(getDirectory, manager, []),
      (root) => {
        try {
          const names = apply(directoryKeys, root, []);
          const { next } = names;
          // One entry after another, each gone before the next is asked.
          const removeNext = (): void => {
            try {
              onSettled(
                apply(next, names, []),
                (result) => {
                  try {
                    if (result.done === true) {
                      done();
                      return;
                    }
                    onSettled(
                      apply(loose(removeEntry), root, [
                        result.value,
                        { __proto__: null, recursive: true },
                      ]),
                      removeNext,
                      removeNext
                    );
                  } catch {
                    done();
                  }
                },
                done
              );
            } catch {
              done();
            }
          };
          removeNext();
        } catch {
          done();
        }
      },
      done
    );
  });
  settled();
};

/** Whether `value` is the kit's page runtime, as `import()` loads it. */
const isRuntime = (value: unknown): value is FrameRuntime =>
  typeof value === "object" &&
  value !== null &&
  "runPage" in value &&
  typeof value.runPage === "function";

/**
 * The frame's start, for the build `bundle` names: what Grasp's page
 * hands it (`start`), the entry with its key, and the page's run.
 */
const runFrame = (bundle: FrameConfig): void => {
  madeLimits = bundle.madeFiles;
  // What the entry uses, taken before any code of the page's runs: none of
  // it read through a prototype the page's code could fill, nor one
  // another frame of this address beside it on the page could, which
  // reaches this window. So no `await` and no promise resolved with an
  // object, each of which reads a `then` (the request is an
  // `XMLHttpRequest`, heard by its events, as `fetch` and `json()` resolve
  // theirs with the answer, the seal in it), no iterator, `in` or field
  // that isn't the object's own, and objects with no prototype, which
  // `JSON.stringify` reads no `toJSON` or field of the page's from.
  const Xhr = XMLHttpRequest;
  const openXhr = loose(XMLHttpRequest.prototype.open);
  const { setRequestHeader, send } = XMLHttpRequest.prototype;
  const statusOf = getterOf(XMLHttpRequest.prototype, "status");
  const answerOf = getterOf(XMLHttpRequest.prototype, "responseText");
  const { parse, stringify } = JSON;
  const headOf = getterOf(Document.prototype, "head");
  const appendChild = loose(Node.prototype.appendChild);
  const removeElement = Element.prototype.remove;
  const createTextNode = loose(Document.prototype.createTextNode);
  // What this tab kept at the address (`sessionStorage`) is this tab's
  // alone: an entry in another tab, which forgot all the address kept
  // origin-wide, never reached it. So the tab is marked once it forgot it,
  // with the mark core gives this person's session at this address (one
  // no code here can make for anyone else), and an entered open forgets
  // the tab's again unless the mark is there. A mark gone, changed or
  // unreadable (no `sessionStorage`) is only one forgetting more.
  const tabStorage = (
    describe(window, "sessionStorage") ??
    describe(Window.prototype, "sessionStorage")
  )?.get;
  const readItem = Storage.prototype.getItem;
  const writeItem = Storage.prototype.setItem;
  const clearItems = Storage.prototype.clear;
  // A name of Grasp's own, which no App's would take for its own.
  const tabMarkKey = "__grasp_reserved_tab_mark";
  const tabOf = (): unknown =>
    tabStorage === undefined ? null : apply(tabStorage, window, []);
  const tabMarked = (): boolean => {
    try {
      return apply(readItem, tabOf(), [tabMarkKey]) === bundle.mark;
    } catch {
      return false;
    }
  };
  const markTab = (forget: boolean): void => {
    try {
      const tab = tabOf();
      if (forget) {
        apply(clearItems, tab, []);
      }
      apply(writeItem, tab, [tabMarkKey, bundle.mark]);
    } catch {
      // No storage of the tab's: nothing kept in it to forget.
    }
  };
  /**
   * Posts `body` to `address`, then calls `answered` with what an answer
   * of success holds, or `refused` for any other answer, or none.
   */
  const postJson = (
    address: string,
    body: object,
    answered: (answer: unknown) => void,
    refused: () => void
  ): void => {
    const xhr = new Xhr();
    apply(listen, xhr, [
      "loadend",
      () => {
        const status = statusOf(xhr);
        if (status < 200 || status > 299) {
          refused();
          return;
        }
        let answer: unknown = null;
        try {
          answer = apply(parse, null, [answerOf(xhr)]);
        } catch {
          refused();
          return;
        }
        answered(answer);
      },
    ]);
    apply(openXhr, xhr, ["POST", address]);
    apply(setRequestHeader, xhr, ["content-type", "application/json"]);
    apply(send, xhr, [apply(stringify, null, [body])]);
  };
  /** Adds `node` to the document's head, or nothing without one. */
  const toHead = (node: Node): void => {
    const head = headOf(document);
    if (head !== null) {
      apply(appendChild, head, [node]);
    }
  };
  /** The build's own modules, asked for at once (see `enter`). */
  const preloadModules = (): void => {
    const { preload } = bundle;
    for (let at = 0; at < preload.length; at += 1) {
      const module = preload[at];
      if (module === undefined) {
        continue;
      }
      const link = apply(createElement, document, ["link"]);
      apply(setAttribute, link, ["rel", "modulepreload"]);
      apply(setAttribute, link, ["integrity", module.integrity]);
      // The browser's own, which the locks above refuse the page.
      apply(setAttribute, link, ["href", module.address]);
      toHead(link);
      apply(removeElement, link, []);
    }
  };
  // Enters the App's address with the key the page's start handed over
  // (core's app-hosts.ts), unless this document's open was entered
  // already: core has the browser clear what the address kept and answers
  // a seal; this script forgets what the address kept itself as well,
  // before any of the page's code runs, and only then hands the seal back,
  // for the cookie. Then the build's own modules are asked for at once, as
  // the document's links ask for the kit's: only now, with the address's
  // cookie.
  // Then `entered`, or `refused` where core doesn't let it in.
  const enter = (
    key: string,
    entered: () => void,
    refused: () => void
  ): void => {
    if (bundle.entered) {
      markTab(!tabMarked());
      preloadModules();
      entered();
      return;
    }
    postJson(
      pageEnterPath,
      { __proto__: null, key, binding: bundle.binding },
      (answer) => {
        // The answer's own, never one of `Object.prototype`'s.
        const seal: unknown =
          typeof answer === "object" && answer !== null
            ? describe(answer, "seal")?.value
            : undefined;
        forgetStorage(() => {
          markTab(true);
          postJson(
            pageEnteredPath,
            { __proto__: null, seal, binding: bundle.binding },
            () => {
              preloadModules();
              entered();
            },
            refused
          );
        });
      },
      refused
    );
  };
  // The person's acts, on `port`: `true` for a trusted click of the
  // primary button, at most one a task; `false` for every trusted press,
  // which drops an act not yet spent.
  const reportActs = (port: MessagePort): void => {
    // This task's click is taken: by a click already (a label's click and
    // the click it passes on to its control are one act), or by a key's
    // repeat (a held Enter clicks in its repeat's task). Cleared by the
    // next press or key's release, another task's (a held Space clicks as
    // it is let go), or a message of this script's own channel, a task
    // later (a browser may run input before that message).
    let taken = false;
    const taskChannel = new Channel();
    const taskSender = port1Of(taskChannel);
    const taskReceiver = port2Of(taskChannel);
    apply(listen, taskReceiver, [
      "message",
      () => {
        taken = false;
      },
    ]);
    apply(startPort, taskReceiver, []);
    const endTask = (): void => {
      taken = true;
      apply(post, taskSender, [null]);
    };
    const pressed = (event: Event): void => {
      if (!event.isTrusted) {
        return;
      }
      taken = false;
      apply(post, port, [false]);
      if (typeOf(event) === "keydown" && repeatOf(event)) {
        endTask();
      }
    };
    const released = (event: Event): void => {
      if (event.isTrusted) {
        taken = false;
      }
    };
    const clicks = (event: Event): void => {
      if (!event.isTrusted || taken || buttonOf(event) !== 0) {
        return;
      }
      apply(post, port, [true]);
      endTask();
    };
    apply(listen, window, ["pointerdown", pressed, true]);
    apply(listen, window, ["keydown", pressed, true]);
    apply(listen, window, ["keyup", released, true]);
    apply(listen, window, ["click", clicks, true]);
  };
  // The port the page's code gets for the bridge on `port`, the page's:
  // text and the end of the session (`null`), passed on both ways. Out at
  // once, by the port's own `postMessage`, which the page's code can't
  // replace (what the port delivers otherwise reaches nothing): a message
  // takes its place on `port` among the acts `reportActs` posts as it is
  // sent, the ask a click's handler makes after that click's `true`. Where
  // the person acts (`acting`), what the frame sends once its own
  // activation has ended goes after a word that it ended (`false`), which
  // drops every act before it: a save or a link asked long after its click
  // pays with no act.
  const relayed = (port: MessagePort, acting: boolean): MessagePort => {
    const channel = new Channel();
    const port1 = port1Of(channel);
    const port2 = port2Of(channel);
    lock(port2, "postMessage", {
      value: (data: unknown) => {
        if (typeof data !== "string" && data !== null) {
          return;
        }
        if (acting && !activeNow()) {
          apply(post, port, [false]);
        }
        apply(post, port, [data]);
      },
      writable: false,
    });
    apply(listen, port, [
      "message",
      (event: MessageEvent) => {
        const data = dataOf(event);
        if (typeof data === "string" || data === null) {
          apply(post, port1, [data]);
        }
      },
    ]);
    apply(startPort, port1, []);
    apply(startPort, port, []);
    return port2;
  };
  // A card picture's frame (a preview build with two ports) stands its
  // clock still so the picture is the same each time: best effort, `Intl`,
  // `performance` and `Temporal` keep the real time.
  const freezeClock = (): void => {
    const RealDate = Date;
    const at = pictureMoment;
    const FrozenDate = function FrozenDate(
      this: unknown,
      ...args: unknown[]
    ): unknown {
      return new.target === undefined
        ? apply(RealDate.prototype.toString, new RealDate(at), [])
        : construct(RealDate, args.length === 0 ? [at] : args, new.target);
    };
    FrozenDate.prototype = RealDate.prototype;
    FrozenDate.now = () => at;
    FrozenDate.parse = RealDate.parse;
    FrozenDate.UTC = RealDate.UTC;
    lock(RealDate.prototype, "constructor", {
      value: FrozenDate,
      writable: false,
    });
    lock(window, "Date", { value: FrozenDate, writable: false });
  };
  /** Runs the page, once let in with `key`; the page hears at once if not. */
  const startPage = (
    key: string,
    generation: unknown,
    ports: readonly MessagePort[],
    pictured: boolean
  ): void => {
    // By index: an array's iterator is another frame's to replace. And
    // only an index it has: one past its end reads `Array.prototype`'s.
    const bridgePort = ports[0];
    // A picture's port, or none: as left out (the runtime's default).
    const picturePort = pictured ? ports[1] : undefined;
    enter(
      key,
      () => {
        // Only once let in: its packages' stylesheets, which it imports
        // from the App's directory, are served only to a frame let in.
        const style = apply(createElement, document, ["style"]);
        apply(setAttribute, style, [pageStyleAttribute, ""]);
        apply(appendChild, style, [
          apply(createTextNode, document, [bundle.css]),
        ]);
        toHead(style);
        onSettled(
          import(bundle.runtime),
          (runtime: unknown) => {
            if (isRuntime(runtime) && bridgePort !== undefined) {
              void runtime.runPage(
                relayed(bridgePort, !pictured),
                bundle.entry,
                {
                  load,
                  artifact: bundle.artifact,
                  generation,
                  host: bundle.host,
                },
                bundle.build,
                picturePort
              );
            }
          },
          () => {
            // No runtime: the page hears no render, and gives up on it
            // after its time, as on any page that never renders.
          }
        );
      },
      () => {
        // Not let in: the page hears it now, rather than wait out its time.
        page.postMessage({ type: pageFrameNotEntered, load }, bundle.host);
      }
    );
  };
  const ownField = (value: object, name: string): unknown =>
    describe(value, name)?.value;
  const start = (event: MessageEvent): void => {
    const data = dataOf(event);
    const ports = portsOf(event);
    const pictured = ports.length === 2 && bundle.preview;
    if (
      sourceOf(event) !== page ||
      originOf(event) !== bundle.host ||
      typeof data !== "object" ||
      data === null ||
      ownField(data, "type") !== pageFrameMessage ||
      ownField(data, "load") !== load ||
      ownField(data, "artifact") !== bundle.artifact
    ) {
      return;
    }
    const key = ownField(data, "key");
    if (typeof key !== "string" || (ports.length !== 1 && !pictured)) {
      return;
    }
    // Nothing after this listener hears the start, which carries the key:
    // not one another frame of this address beside it on the page put on
    // this window.
    apply(stopNow, event, []);
    apply(unlisten, window, ["message", start, true]);
    if (pictured) {
      freezeClock();
    }
    // Nobody acts in a picture.
    const acts = ports[0];
    if (!pictured && acts !== undefined) {
      reportActs(acts);
      saves = acts;
    }
    startPage(key, ownField(data, "generation"), ports, pictured);
  };
  if (trustedTypesEnforced) {
    // In the capture phase, before any other listener of this window's.
    apply(listen, window, ["message", start, true]);
  }
  // The page asks after a `load` of the frame whether this document is
  // still the one it started (a link to a part of it fires one in WebKit):
  // only this document answers, as no other loads this script with this
  // load's start (page-host.ts).
  apply(listen, window, [
    "message",
    (event: MessageEvent) => {
      const data = dataOf(event);
      if (
        sourceOf(event) === page &&
        originOf(event) === bundle.host &&
        typeof data === "object" &&
        data !== null &&
        ownField(data, "type") === pageFramePing &&
        ownField(data, "load") === load
      ) {
        page.postMessage({ type: pageFramePong, load }, bundle.host);
      }
    },
  ]);
  page.postMessage(
    { type: pageFrameReady, load, supported: trustedTypesEnforced },
    bundle.host
  );
};

// The App's address's page that forgets (app-hosts.ts): this script, all
// its locks in place, forgets what the address kept, says so, and runs
// nothing else.
if (pageConfig.forget === true) {
  forgetStorage(() => {
    page.postMessage(pageFrameForgotten, pageConfig.host);
  });
} else {
  runFrame(pageConfig);
}
