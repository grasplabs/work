// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";

import {
  act,
  FailedError,
  lineOf,
  openAdmin,
  settle,
  until,
} from "../../test/app.tsx";

// Adding an organization, as staff check it before creating it: beside the
// fields, everything it will be created with and what is still to do, from
// what is typed and found so far; and when how its people sign in can't be
// looked up, the way to look again or give it by hand. What creating it
// does is the Worker's (test/create-organization.test.ts) and the journey's
// (e2e/admin/create-organization.e2e.ts).

/** The control the label `words` names. */
const field = (words: string): HTMLInputElement | null => {
  const label = [...document.querySelectorAll("label")].find(
    (each) => each.textContent?.trim() === words
  );
  const control =
    label === undefined
      ? null
      : document.querySelector(`[id="${label.htmlFor}"]`);
  return control instanceof HTMLInputElement ? control : null;
};

/** Sets `control`'s value as a person types it, through its own setter. */
const typeInto = async (control: HTMLInputElement | null, value: string) => {
  await act(() => {
    if (control === null) {
      return;
    }
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(control, value);
    control.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};

/** The review beside the fields. */
const review = (): Element =>
  document.querySelector('aside[aria-label="Check before creating"]') ??
  document.body;

/** What the review says is still to do. */
const stillToDo = (): string[] =>
  [...review().querySelectorAll("ul li")].map(
    (each) => each.textContent?.trim() ?? ""
  );

/** The button that looks its sign-in up again. */
const again = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("main button")].find(
    (each) => each.textContent?.trim() === "Look it up again"
  );

const reads = {
  fetchCreateOptions: { clientDomain: "grasp.test" },
  checkClientIdFn: { problem: null },
};

describe("a new organization", () => {
  it("shows beside the fields everything it will be created with and what is still to do, before anything is created", async () => {
    const page = await openAdmin("/new-organization", {
      ...reads,
      detectSignInFn: { provider: "google", googleHostedDomain: "acme.com" },
    });
    const empty = stillToDo();
    await typeInto(field("Name"), "Acme");
    await typeInto(field("Organization email domain"), "acme.com");
    await until(() =>
      (lineOf(review(), "Sign-in") ?? "").includes("found from")
    );
    await typeInto(field("First admin's email"), "ada@other.com");
    const elsewhere = stillToDo();
    await typeInto(field("First admin's email"), "ada@acme.com");
    const root = review();

    expect({
      empty,
      elsewhere,
      corrected: stillToDo(),
      lines: [
        "Opens at",
        "Email domains",
        "Sign-in",
        "Invited admin",
        "Runs on",
      ].map((label) => lineOf(root, label)),
      created: page.calls.some(({ fn }) => fn === "startClient"),
    }).toStrictEqual({
      empty: [
        "Enter the organization name.",
        "Enter an email domain.",
        "Enter the first admin’s email address.",
      ],
      elsewhere: [
        "Its first admin's email must be at one of its email domains.",
      ],
      corrected: [],
      lines: [
        "acme.grasp.test",
        "acme.com",
        "Google Workspace, found from acme.com",
        "ada@acme.com",
        "Grasp Cloud, EU",
      ],
      created: false,
    });
  });

  it("offers to look up its sign-in again, or to give it by hand, when the lookup fails", async () => {
    let lookups = 0;
    await openAdmin("/new-organization", {
      ...reads,
      detectSignInFn: () => {
        lookups += 1;
        if (lookups === 1) {
          throw new FailedError();
        }
        return { provider: "microsoft", entraTenantId: "tenant-1" };
      },
    });
    await typeInto(field("Organization email domain"), "acme.com");
    await until(() => again() !== undefined);
    const failed = {
      byHand: field("Google Workspace primary domain") !== null,
      line: lineOf(review(), "Sign-in"),
      toDo: stillToDo().includes("Enter the primary Google Workspace domain."),
    };
    await act(() => {
      again()?.click();
    });
    await until(() =>
      (lineOf(review(), "Sign-in") ?? "").includes("found from")
    );

    expect({ failed, found: lineOf(review(), "Sign-in") }).toStrictEqual({
      failed: {
        byHand: true,
        line: "Google Workspace, id still to give",
        toDo: true,
      },
      found: "Microsoft 365, found from acme.com",
    });
  });
});
