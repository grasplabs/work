// @vitest-environment happy-dom
import type { BillingSettings } from "@grasp-os/shared/org-settings";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { BillingCard } from "./billing-card.tsx";
import type { SaveBilling } from "./billing-card.tsx";
import { useAgentChange } from "./use-agent-change.ts";

// Settings › Billing as its page puts it together: the billing details'
// card and its dialog, and a billing email's switch, against core's
// `orgSettings` as the page reaches it over RPC, faked: it keeps the
// details a change names, and the page's next read answers with them.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** What core keeps of the billing details, as the page read them first. */
const first: BillingSettings = {
  company: "Acme",
  address: null,
  vatNumber: null,
  email: null,
  emailInvoices: false,
  emailReceipts: false,
};

/** The card and an Email invoices switch on `billing`, as the page saves them. */
const Page = ({ billing }: { billing: BillingSettings }) => {
  const { change } = useAgentChange();
  const save: SaveBilling = async (changed, report) =>
    await change(
      async (session) => await session.orgSettings.updateBilling(changed),
      report
    );
  return (
    <>
      <BillingCard billing={billing} save={save} />
      <button
        onClick={() => {
          void save({ emailInvoices: !billing.emailInvoices });
        }}
        type="button"
      >
        Email invoices
      </button>
    </>
  );
};

/** The page on what `kept` holds. */
const shown = async (): Promise<{
  kept: () => BillingSettings;
  /** Another admin's change, which this page hasn't read. */
  changedElsewhere: (change: Partial<BillingSettings>) => void;
  /** Whether core's answers to changes it made are lost from now on. */
  loseAnswers: (lost: boolean) => void;
  /** Holds core's answer to the next change it makes until it is settled. */
  holdAnswer: () => PromiseWithResolvers<void>;
}> => {
  let kept = first;
  let answerLost = false;
  let held: PromiseWithResolvers<void> | undefined;
  const orgSettings = {
    billing: async (): Promise<BillingSettings> => await Promise.resolve(kept),
    // As core answers: the details as it keeps them now.
    updateBilling: async (
      change: Partial<BillingSettings>
    ): Promise<BillingSettings> => {
      kept = { ...kept, ...change };
      const answer = held;
      held = undefined;
      await answer?.promise;
      if (answerLost) {
        throw new Error("The connection dropped.");
      }
      return await Promise.resolve(kept);
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { orgSettings: typeof orgSettings }) => Promise<T>
    ): Promise<T> => await action({ orgSettings }),
  };
  const rootRoute = createRootRoute({
    loader: async () => await orgSettings.billing(),
    component: () => <Page billing={rootRoute.useLoaderData()} />,
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory(),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  await settled();
  return {
    kept: () => kept,
    changedElsewhere: (change) => {
      kept = { ...kept, ...change };
    },
    loseAnswers: (lost) => {
      answerLost = lost;
    },
    holdAnswer: () => {
      held = Promise.withResolvers();
      return held;
    },
  };
};

/** An element's words as a screen reader hears them: what is hidden from it left out. */
const wordsOf = (element: Element): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent?.trim() ?? "";
};

const press = async (words: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].findLast(
    (each) => wordsOf(each) === words
  );
  if (button === undefined) {
    throw new TypeError(`No button ${words}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  await settled();
};

/** Types `value` into the open dialog's Company field. */
const company = async (value: string): Promise<void> => {
  const input = document.querySelector<HTMLInputElement>(
    '[role="dialog"] input'
  );
  if (input === null) {
    throw new TypeError("No Company field");
  }
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

/** Types `value` into the open dialog's field labelled `label`. */
const fill = async (label: string, value: string): Promise<void> => {
  const named = [
    ...document.querySelectorAll<HTMLLabelElement>('[role="dialog"] label'),
  ].find((each) => each.textContent.trim() === label);
  const input = document.querySelector<HTMLInputElement>(
    `[id="${named?.htmlFor ?? ""}"]`
  );
  if (input === null) {
    throw new TypeError(`No ${label} field`);
  }
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

describe("Settings › Billing", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("keeps details saved in the dialog when a billing email is switched after them", async () => {
    const { kept } = await shown();

    await press("Email invoices");
    await press("Edit billing information");
    await company("Acme BV");
    await press("Save");
    await press("Email invoices");

    expect({
      company: kept().company,
      emailInvoices: kept().emailInvoices,
    }).toStrictEqual({ company: "Acme BV", emailInvoices: false });
  });

  it("saves only the details changed in the dialog, so another admin's change meanwhile stays", async () => {
    const { kept, changedElsewhere } = await shown();

    await press("Edit billing information");
    changedElsewhere({ email: "finance@acme.test", emailReceipts: true });
    // Typed and put back: not a change.
    await fill("Billing email", "a");
    await fill("Billing email", "");
    await company("Acme BV");
    await press("Save");

    expect(kept()).toStrictEqual({
      ...first,
      company: "Acme BV",
      email: "finance@acme.test",
      emailReceipts: true,
    });
  });

  it("leaves a detail put back alone after a save that failed, whatever another admin made of it since", async () => {
    const { kept, changedElsewhere, loseAnswers } = await shown();

    await press("Edit billing information");
    await fill("Billing email", "a");
    await fill("Billing email", " ");
    await company("Acme BV");
    changedElsewhere({ email: "finance@acme.test" });
    loseAnswers(true);
    await press("Save");
    loseAnswers(false);
    await company("Acme NV");
    // Save says for a moment that it didn't work, and takes no press then.
    await vi.waitFor(async () => {
      await press("Save");
    }, 4000);

    expect(kept()).toStrictEqual({
      ...first,
      company: "Acme NV",
      email: "finance@acme.test",
    });
  });

  it("saves a detail put back after a save whose answer was lost", async () => {
    const { kept, loseAnswers } = await shown();

    loseAnswers(true);
    await press("Edit billing information");
    await company("Acme BV");
    await press("Save");
    loseAnswers(false);
    await company("Acme");
    // Save says for a moment that it didn't work, and takes no press then.
    await vi.waitFor(async () => {
      await press("Save");
    }, 4000);

    expect(kept().company).toBe("Acme");
  });

  it("saves a detail put back while a save whose answer was lost still ran", async () => {
    const { kept, holdAnswer } = await shown();

    const answer = holdAnswer();
    await press("Edit billing information");
    await company("Acme BV");
    await press("Save");
    await company("Acme");
    answer.reject(new Error("The connection dropped."));
    await settled();
    // Save says for a moment that it didn't work, and takes no press then.
    await vi.waitFor(async () => {
      await press("Save");
    }, 4000);

    expect(kept().company).toBe("Acme");
  });

  it("saves the VAT number and billing email from the dialog, and shows them on the card as core keeps them", async () => {
    const { kept } = await shown();

    await press("Edit billing information");
    await fill("VAT number", "NL123456789B01");
    await fill("Billing email", "finance@acme.test");
    await press("Save");

    const card = document.body.textContent;
    expect({
      kept: { vatNumber: kept().vatNumber, email: kept().email },
      shown: ["NL123456789B01", "finance@acme.test"].map((words) =>
        card.includes(words)
      ),
    }).toStrictEqual({
      kept: { vatNumber: "NL123456789B01", email: "finance@acme.test" },
      shown: [true, true],
    });
  });
});
