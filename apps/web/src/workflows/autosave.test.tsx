// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { KeepUnsaved, Unsaved, useAutosave } from "./autosave.tsx";
import type { Outcome } from "./autosave.tsx";

// A change beside a panel's fields (a branch, a copy, a move under Yes),
// asked for while something is still to save: made once that is, and never
// for what its builder threw away, wrote anew or can't save.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Does `run`, then lets every update on its way land. */
const act$ = async (run: () => void): Promise<void> => {
  await act(async () => {
    run();
    for (let turn = 0; turn < 10; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await Promise.resolve();
    }
  });
};

type Fields = Readonly<Record<string, string>>;

/** The draft the panel edits, and how its saves go. */
interface Draft {
  held: Fields;
  refuses: boolean;
  /** Whether a change of it is on its way, this panel's own or another. */
  locked: boolean;
  /** What a save waits for. */
  until: Promise<boolean> | undefined;
  /** The fields in the draft as each change beside them was made. */
  made: Fields[];
}

/** Saves `texts` in `draft`, as core would. */
const save = async (draft: Draft, texts: Fields): Promise<Outcome> => {
  await draft.until;
  const bad = Object.entries(texts).filter(([, text]) => text === "bad");
  if (bad.length > 0) {
    return { invalid: Object.fromEntries(bad) };
  }
  if (draft.refuses) {
    return "failed";
  }
  draft.held = { ...draft.held, ...texts };
  return "saved";
};

/** Makes a change beside the fields. */
const copy = (draft: Draft) => {
  draft.made.push(draft.held);
};

const Panel = ({ draft, revision }: { draft: Draft; revision: number }) => {
  const [saves, setSaves] = useState(0);
  const autosave = useAutosave({
    at: `${String(revision)}.${String(saves)}`,
    held: draft.held,
    locked: draft.locked,
    place: "wait:pause",
    has: (key, text) => draft.held[key] === text,
    write: async (texts) => {
      const outcome = await save(draft, texts);
      if (outcome === "saved") {
        setSaves((before) => before + 1);
      }
      return outcome;
    },
  });
  return (
    <>
      {["first", "second"].map((key) => (
        <input
          aria-label={key}
          key={key}
          readOnly={autosave.held}
          onBlur={autosave.handleLeave}
          onChange={(event) => {
            autosave.type({ [key]: event.target.value });
          }}
          value={autosave.edits[key] ?? draft.held[key] ?? ""}
        />
      ))}
      <button
        onClick={() => {
          autosave.handleAfter(() => {
            copy(draft);
          });
        }}
        type="button"
      >
        Copy
      </button>
      <Unsaved
        autosave={autosave}
        locked={false}
        nameOf={(key) => key}
        typedIn={(_key, text) => text}
      />
    </>
  );
};

const step = JSON.stringify({ steps: [{ id: "pause", type: "wait" }] });
const gone = JSON.stringify({ steps: [] });

const render = (draft: Draft, revision: number, source = step) => {
  root?.render(
    <I18nProvider i18n={i18n}>
      <KeepUnsaved source={source}>
        <Panel draft={draft} revision={revision} />
      </KeepUnsaved>
    </I18nProvider>
  );
};

/** Draws the panel over `draft`, in an editor over `source`. */
const draw = async (draft: Draft, revision = 1, source = step) => {
  await act$(() => {
    render(draft, revision, source);
  });
};

const press = async (name: string) => {
  await act$(() => {
    [...document.querySelectorAll("button")]
      .find(({ textContent }) => textContent === name)
      ?.click();
  });
};

const field = (name: string) =>
  document.querySelector<HTMLInputElement>(`input[aria-label='${name}']`);

const type = async (name: string, text: string) => {
  await act$(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field(name), text);
    field(name)?.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const leave = async (name: string) => {
  await act$(() => {
    field(name)?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
};

/** Lets what waits for the end of this turn come. */
const turn = async () => {
  await act(async () => {
    const next = Promise.withResolvers<boolean>();
    setTimeout(() => {
      next.resolve(true);
    }, 0);
    await next.promise;
  });
};

/** What was made beside the fields after `run`, in an editor of its own. */
const madeBy = async (run: (draft: Draft) => Promise<void>) => {
  const draft: Draft = {
    held: { first: "1", second: "2" },
    refuses: false,
    locked: false,
    until: undefined,
    made: [],
  };
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await draw(draft);
  await run(draft);
  await act$(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return draft.made;
};

/** Types what can't be saved, then asks for a change beside it. */
const invalid = async () => {
  await type("first", "bad");
  await press("Copy");
};

/** The same with a save that is refused; the next one isn't. */
const refused = async (draft: Draft) => {
  draft.refuses = true;
  await type("first", "one");
  await press("Copy");
  draft.refuses = false;
};

describe("a change beside the fields of a panel", () => {
  beforeAll(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("is made once, on what was typed, as that is saved: at once, by Try again, or put over someone else's", async () => {
    const refusedThenTried = async (presses: number) =>
      await madeBy(async (draft) => {
        draft.refuses = true;
        await type("first", "one");
        for (let count = 0; count < presses; count += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one press after another
          await press("Copy");
        }
        draft.refuses = false;
        await press("Try again");
      });

    expect({
      typed: await madeBy(async () => {
        await type("first", "one");
        await press("Copy");
      }),
      nothingTyped: await madeBy(async () => {
        await press("Copy");
      }),
      tried: await refusedThenTried(1),
      // Pressed again as nothing had come of it: still the one.
      pressedAgain: await refusedThenTried(2),
      over: await madeBy(async (draft) => {
        await type("first", "one");
        draft.held = { first: "theirs", second: "2" };
        await draw(draft, 2);
        await press("Copy");
        await press("Use what I typed");
      }),
      // What was typed since can't be saved: that holds up its own save only.
      typedSince: await madeBy(async (draft) => {
        const gate = Promise.withResolvers<boolean>();
        draft.until = gate.promise;
        await type("first", "one");
        await press("Copy");
        await type("second", "bad");
        await leave("second");
        await act$(() => {
          gate.resolve(true);
        });
      }),
    }).toStrictEqual({
      typed: [{ first: "one", second: "2" }],
      nothingTyped: [{ first: "1", second: "2" }],
      tried: [{ first: "one", second: "2" }],
      pressedAgain: [{ first: "one", second: "2" }],
      over: [{ first: "one", second: "2" }],
      typedSince: [{ first: "one", second: "2" }],
    });
  });

  it("isn't needed for what was typed to be saved as the whole editor goes, its field never left", async () => {
    let saved: Fields | undefined;
    await madeBy(async (draft) => {
      await type("first", "one");
      const before = draft.held;
      await act$(() => {
        root?.unmount();
      });
      saved = draft.held === before ? undefined : draft.held;
    });

    expect(saved).toStrictEqual({ first: "one", second: "2" });
  });

  it("is never made once what was typed can't be saved, is thrown away or written anew, or its step is gone", async () => {
    expect({
      invalidDiscarded: await madeBy(async () => {
        await invalid();
        await press("Discard");
      }),
      invalidPutRight: await madeBy(async () => {
        await invalid();
        await type("first", "one");
        await leave("first");
      }),
      refusedDiscarded: await madeBy(async (draft) => {
        await refused(draft);
        await press("Discard");
      }),
      refusedThenAnother: await madeBy(async (draft) => {
        await refused(draft);
        await type("second", "two");
        await leave("second");
      }),
      theirsKept: await madeBy(async (draft) => {
        await type("first", "one");
        draft.held = { first: "theirs", second: "2" };
        await draw(draft, 2);
        await press("Copy");
        await press("Keep the newest");
      }),
      theirsWrittenOver: await madeBy(async (draft) => {
        await type("first", "one");
        draft.held = { first: "theirs", second: "2" };
        await draw(draft, 2);
        await press("Copy");
        await type("first", "another");
        await leave("first");
      }),
      stepGone: await madeBy(async (draft) => {
        await refused(draft);
        await draw(draft, 2, gone);
      }),
    }).toStrictEqual({
      invalidDiscarded: [],
      invalidPutRight: [],
      refusedDiscarded: [],
      refusedThenAnother: [],
      theirsKept: [],
      theirsWrittenOver: [],
      stepGone: [],
    });
  });

  it.each([
    { ending: "pointerup" },
    { ending: "mouseup" },
    { ending: "pointercancel" },
    { ending: "blur" },
  ])(
    "says a field can't be saved only once the press that left it is over ($ending), so what was pressed is still there for its click",
    async ({ ending }) => {
      let pressed = true;
      const pressing = vi
        .spyOn(document, "querySelector")
        .mockImplementation((selector: string) => {
          if (selector === ":active") {
            return pressed ? document.body : null;
          }
          return document.querySelectorAll(selector)[0] ?? null;
        });
      const said: boolean[] = [];
      const says = () => {
        said.push(document.body.textContent.includes("Not saved yet"));
      };
      const made = await madeBy(async () => {
        await type("first", "bad");
        await leave("first");
        await turn();
        says();
        await press("Copy");
        pressed = false;
        window.dispatchEvent(new Event(ending));
        await turn();
        says();
      });
      pressing.mockRestore();

      // Asked for in that same press, a copy never comes of it either.
      expect({ said, made }).toStrictEqual({ said: [false, true], made: [] });
    }
  );
});

/** What the panel shows: its fields, and whether it says they aren't saved. */
const shown = () => ({
  first: field("first")?.value,
  second: field("second")?.value,
  unsaved: document.body.textContent.includes("Not saved yet"),
});

/** Two fields on their way, the first as it can't be saved; `meanwhile` before that is said. */
const badFirst = async (meanwhile: () => Promise<void>) => {
  let came: unknown;
  await madeBy(async (draft) => {
    const gate = Promise.withResolvers<boolean>();
    draft.until = gate.promise;
    await type("first", "bad");
    await type("second", "two");
    await leave("second");
    await meanwhile();
    await act$(() => {
      gate.resolve(true);
    });
    const said = shown();
    await leave("first");
    came = { said, held: draft.held };
  });
  return came;
};

describe("a save of a panel that waited its turn", () => {
  beforeAll(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("leaves the panel's fields in reach while it goes, as one that goes at once does", async () => {
    const reached: unknown[] = [];
    await madeBy(async (draft) => {
      draft.locked = true;
      await draw(draft);
      await type("first", "one");
      await leave("first");
      reached.push(field("first")?.readOnly);

      // The other change ends, and this save goes, locking the draft itself.
      const gate = Promise.withResolvers<boolean>();
      draft.until = gate.promise;
      draft.locked = false;
      await draw(draft);
      draft.locked = true;
      await draw(draft);
      reached.push(field("first")?.readOnly);
      // Typed meanwhile and not left yet: not this save's, nor one of its own.
      await type("second", "tw");

      draft.locked = false;
      await act$(() => {
        gate.resolve(true);
      });
      await draw(draft);
      reached.push(draft.held, shown().second);
    });

    expect(reached).toStrictEqual([
      true,
      false,
      { first: "one", second: "2" },
      "tw",
    ]);
  });
});

describe("a save of a panel that doesn't go through", () => {
  beforeAll(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("says nothing of a field written anew since, and saves that with the rest, but holds back what still can't be saved", async () => {
    const good = { first: "one", second: "two" };

    expect({
      anew: await badFirst(async () => {
        await type("first", "one");
        await leave("first");
      }),
      other: await badFirst(async () => {
        await type("second", "three");
        await leave("second");
      }),
    }).toStrictEqual({
      anew: { said: { ...good, unsaved: false }, held: good },
      other: {
        said: { first: "bad", second: "three", unsaved: true },
        held: { first: "1", second: "2" },
      },
    });
  });

  it("offers back what someone else wrote over in the very turn its save starts, and doesn't put it over theirs", async () => {
    let came: unknown;
    await madeBy(async (draft) => {
      draft.refuses = true;
      await type("first", "one");
      await act$(() => {
        field("first")?.dispatchEvent(
          new FocusEvent("focusout", { bubbles: true })
        );
        draft.held = { first: "theirs", second: "2" };
        flushSync(() => {
          render(draft, 2);
        });
      });
      const said = shown();
      const offered = document.body.textContent.includes("You typed “one”.");
      await press("Keep the newest");
      came = { said, offered, after: shown() };
    });
    const theirs = { first: "theirs", second: "2", unsaved: false };

    expect(came).toStrictEqual({ said: theirs, offered: true, after: theirs });
  });
});
