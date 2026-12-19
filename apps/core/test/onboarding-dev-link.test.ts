import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { Onboarding } from "../src/onboarding/store.ts";

// `/interviews?dev` on a local stack (src/onboarding/dev-reset.ts): an
// interview given to whoever is signed in, that opens whatever state the
// onboarding is in. The ways it can fail, tried here:
//
// - The object making an interview, or a list, anywhere but a local stack.
// - A stack with no list, plan or agreements yet having nothing to open.
// - Another account signed in being told it has no interview.
// - A stack whose onboarding starts without the interviews (`none`,
//   `setup`) having none to open.

describe("the local stack's interview", () => {
  it("is nothing anywhere but a local stack", async () => {
    await expect(
      onboardingStore(env).devInterviewFor({
        account: "account-anywhere",
        address: "noor@acme.test",
      })
    ).resolves.toBeFalsy();
  });

  it("opens Noor's interview on an empty stack, for whichever account asked for it last", async () => {
    const stub = onboardingStore(env);
    await runInDurableObject(stub, (_store, state) => {
      const local = new Onboarding(state, {
        ...env,
        DEV_SKIP_ROUTER_SECRET: "true",
      });
      const one = { account: "account-1", address: "someone@elsewhere.test" };
      const two = { account: "account-2", address: "admin@acme.test" };
      expect(local.devInterviewFor(one)).toBeTruthy();
      const first = local.openInterview(one);
      // Given to another account, it is that account's alone.
      expect(local.devInterviewFor(two)).toBeTruthy();
      const second = local.openInterview(two);
      const before = local.openInterview(one);
      expect({
        first: first.ok && first.value.name,
        second: second.ok && second.value.name,
        before: before.ok ? "open" : before.code,
      }).toStrictEqual({
        first: "Noor",
        second: "Noor",
        before: "interview.not_found",
      });
    });
  });

  it("opens a newcomer's own interview for the account that opened Noor's before", async () => {
    const stub = onboardingStore(env);
    await runInDurableObject(stub, async (_store, state) => {
      const local = new Onboarding(state, {
        ...env,
        DEV_SKIP_ROUTER_SECRET: "true",
      });
      const tim = { account: "account-tim", address: "tim@acme.test" };
      // Tim, not on the list yet, opens Noor's interview.
      local.devInterviewFor(tim);
      const noor = local.openInterview(tim);
      // The list made again, Tim on it: his own interview opens for him.
      const roster = local.rosterAsMapped();
      const [team] = roster?.teams ?? [];
      await local.saveRoster(
        {
          teams: roster?.teams ?? [],
          people: [
            ...(roster?.people ?? []),
            {
              id: "dev-tim",
              name: "Tim Visser",
              email: tim.address,
              team: team?.id ?? "",
              title: "",
              away: false,
            },
          ],
        },
        { type: "system" }
      );
      expect(local.devInterviewFor(tim)).toBeTruthy();
      const own = local.openInterview(tim);
      expect({
        noor: noor.ok && noor.value.name,
        own: own.ok && own.value.name,
      }).toStrictEqual({ noor: "Noor", own: "Tim" });
    });
  });

  it.each(["none", "setup"])(
    "opens Noor's interview on a fresh stack whose onboarding starts as %s, without the interviews",
    async (preset) => {
      const stub = onboardingStore(env);
      await runInDurableObject(stub, (_store, state) => {
        // A fresh stack: nothing set of the onboarding yet.
        state.storage.sql.exec("DELETE FROM onboarding");
        const local = new Onboarding(state, {
          ...env,
          DEV_SKIP_ROUTER_SECRET: "true",
          ONBOARDING_START: preset,
        });
        const noor = {
          account: `account-${preset}`,
          address: "noor@acme.test",
        };
        expect(local.devInterviewFor(noor)).toBeTruthy();
        const opened = local.openInterview(noor);
        expect({
          opened: opened.ok ? opened.value.name : opened.code,
          open: local.isOpen(),
        }).toStrictEqual({ opened: "Noor", open: true });
      });
    }
  );
});
