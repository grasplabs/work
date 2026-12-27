import { STARTING_ORG_RULES } from "@grasp-os/shared/admin/onboarding-admin";
import type {
  InterviewFact,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";
import type { Roster } from "@grasp-os/shared/onboarding";
import type { StaffWorks } from "@grasp-os/shared/onboarding-staff";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { gateView } from "../src/onboarding/gate.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { adminCommands, adminSnapshot } from "./admin-command.ts";
import { mockIdp } from "./idp.ts";
import {
  answering,
  approveAgreed,
  eachAloneInTheStore,
  interviewOf,
  openedAs,
  participate,
  signedInAs,
} from "./interview-link.ts";
import type { ProviderReply } from "./model-provider.ts";
import {
  auditedDuring,
  keepStaffOut,
  outcome,
  signedInApi,
  unique,
} from "./sign-in.ts";

// Every piece of work for Grasp's staff (GRA-377), as Grasp's admin reads
// it in the snapshot and steers it with commands: as drawn from what its
// people agreed to, with the organization's own rules for when one is
// known, counted as known by hand, and drawn again. The model provider is
// the outside system, faked behind connect. The ways it can fail, tried
// here:
//
// - A read of what people said, by name, without a trace in the audit
//   log; or a trace that names them.
// - Each person's numbers merged into one on the way out.
// - Counting by hand hiding a difference nobody can explain.
// - Drawing again a piece of work nobody agreed to anything about.

const idp = mockIdp();

const dayMs = 24 * 60 * 60 * 1000;

const fact = (id: string, record: string): InterviewFact => ({
  id,
  tag: "step",
  text: record,
  record,
  agreed: true,
  share: "team",
});

/** Opens `person`'s interview and saves it as agreed to, with `facts`. */
const agreeAs = async (
  person: string,
  facts: InterviewFact[]
): Promise<void> => {
  const { link: device } = await openedAs(
    await signedInAs(`${person}@acme.test`)
  );
  const progress: InterviewProgress = {
    person: "completed",
    told: true,
    mode: "type",
    lines: [{ from: "stephen", text: "What starts one?" }],
    facts,
    phase: "readback",
    wants: "end",
    startedAt: Date.now(),
    confirmed: facts.length,
    adding: false,
    addedAt: 0,
  };
  // They take part before anything they say is kept, as their page has them.
  await participate(device);
  await interviewOf(device).save({ version: 0, progress });
  await approveAgreed(device, facts);
};

const reply = (value: object): ProviderReply => ({
  text: JSON.stringify(value),
  inputTokens: 1000,
  outputTokens: 200,
});

/**
 * Ops, led by Lea, with Max, Mia and Noor, who book invoices, and Noor,
 * who also files receipts and hasn't talked; its map drawn from what Lea
 * agreed to, and invoices drawn from what Max and Mia agreed to.
 */
const drawn = async () => {
  const store = onboardingStore(env);
  const id = unique();
  const ids = {
    team: `ops-${id}`,
    lea: `lea-${id}`,
    max: `max-${id}`,
    mia: `mia-${id}`,
    noor: `noor-${id}`,
  };
  const person = (key: "lea" | "max" | "mia" | "noor", name: string) => ({
    id: ids[key],
    name,
    team: ids.team,
    email: `${ids[key]}@acme.test`,
    title: "",
    away: false,
  });
  const roster: Roster = {
    teams: [{ id: ids.team, name: "Ops", lead: ids.lea, does: "", off: false }],
    people: [
      person("lea", "Lea Lind"),
      person("max", "Max Mol"),
      person("mia", "Mia Moor"),
      person("noor", "Noor Nijs"),
    ],
  };
  const by = { type: "system" } as const;
  await store.setPaused(false, by);
  await store.saveRoster(roster, by);
  await store.savePlan(
    {
      start: new Date(Date.now() - dayMs).toISOString().slice(0, 10),
      days: 14,
    },
    by
  );
  await store.setAgreements(
    { processing: true, assessment: true, council: "none" },
    by
  );
  await store.releaseDue();
  await agreeAs(ids.lea, [fact("l1", "Max and Mia book the invoices.")]);
  const map = reply({
    does: "Books the invoices",
    works: [
      {
        name: "booking invoices",
        local: "facturen boeken",
        one: "invoice",
        many: "invoices",
        doers: [ids.max, ids.mia, ids.noor],
        share: 0.8,
      },
      {
        name: "filing receipts",
        local: "bonnetjes archiveren",
        one: "receipt",
        many: "receipts",
        doers: [ids.noor],
        share: 0.2,
      },
    ],
  });
  await answering([map], async () => await store.drawNext());
  await store.releaseDue();
  await agreeAs(ids.max, [fact("m1", "Max opens the invoice in Exact.")]);
  await agreeAs(ids.mia, [fact("i1", "Mia opens the invoice in Exact.")]);
  const invoices = reply({
    starts: "An invoice comes in by email.",
    starts_by: [ids.max, ids.mia],
    steps: [
      { text: "Open the invoice in Exact.", by: [ids.max, ids.mia] },
      { text: "Book it on the cost centre.", by: [ids.max, ids.mia] },
    ],
    notes: [],
    numbers: [
      { person: ids.max, quiet: 20, busy: 40, per: "week", minutes: [2, 4, 9] },
      { person: ids.mia, quiet: 60, busy: 90, per: "week", wrong: 1 },
    ],
    open: ["Who approves an invoice over 5,000 euros?"],
  });
  await answering([invoices], async () => await store.drawNext());
  const [booking, filing] = await store.teamWorks(ids.team);
  return { ids, booking: booking?.id ?? "", filing: filing?.id ?? "" };
};

/** How far the piece of work `id` is known, as core counts it now. */
const knownOf = async (team: string, id: string) => {
  const works = await onboardingStore(env).teamWorks(team);
  const known = works.find((work) => work.id === id)?.known;
  return { state: known?.state, byHand: known?.byHand };
};

/** How much of the company's work counts towards what Grasp knows, 0 to 1. */
const workShare = async () => {
  const { parts } = await gateView(env, await onboardingStore(env).view());
  return parts.find(({ source }) => source === "review")?.known;
};

describe("the work in Grasp's onboarding area", { timeout: 60_000 }, () => {
  // Every test draws its team's work itself (`drawn`), with the provider's
  // replies faked around each `drawNext`; the alarm each agreement sets
  // would draw outside them (`holdAlarm`).
  eachAloneInTheStore();

  it("shows staff each piece of work with each person's numbers apart and its open questions, and every read is on record", async () => {
    const { ids, booking, filing } = await drawn();

    const reads: StaffWorks[] = [];
    const events = await auditedDuring(async () => {
      const { works } = await adminSnapshot();
      reads.push(works);
    });
    const works = reads[0]?.works ?? [];
    const work = works.find(({ id }) => id === booking);
    const numbers = (person: string) => {
      const told = work?.drawn?.told[person];
      return [told?.volume, told?.takes, told?.wrong];
    };
    const text = JSON.stringify(events);
    expect({
      works: works
        .filter(({ team }) => team === ids.team)
        .map(({ id, item, doers, drawn: drawing }) => [
          id,
          item,
          doers,
          drawing === null,
        ]),
      max: numbers(ids.max),
      mia: numbers(ids.mia),
      open: work?.drawn?.open,
      rules: reads[0]?.rules,
      audited: events.map(({ action, actor, target }) => [
        action,
        actor.type,
        target?.type,
      ]),
      named: [ids.max, ids.mia, "Max Mol"].some((name) => text.includes(name)),
    }).toStrictEqual({
      works: [
        [booking, ["invoice", "invoices"], [ids.max, ids.mia, ids.noor], false],
        [filing, ["receipt", "receipts"], [ids.noor], true],
      ],
      max: [[20, 40], [2, 4, 9], null],
      mia: [[60, 90], null, 1],
      open: ["Who approves an invoice over 5,000 euros?"],
      rules: STARTING_ORG_RULES,
      // On record as the admin's read, naming no one.
      audited: [["admin.snapshot.read", "staff", "organization"]],
      named: false,
    });
  });

  it("sends the admin what each person told as counts and yes or no, never the example they shared or a fact of theirs, and nothing while the company keeps Grasp's staff out", async () => {
    const { booking } = await drawn();
    const example = `example-${crypto.randomUUID()}.pdf`;
    const said = `fact-${crypto.randomUUID()}`;
    // As a drawing that kept them would hold them.
    await runInDurableObject(onboardingStore(env), (_instance, state) => {
      const [row] = state.storage.sql
        .exec<{ drawn: string }>(
          "SELECT drawn FROM drawn_works WHERE work = ?",
          booking
        )
        .toArray();
      const drawing = z
        .object({
          told: z.record(z.string(), z.record(z.string(), z.unknown())),
        })
        .loose()
        .parse(JSON.parse(row?.drawn ?? "{}"));
      for (const told of Object.values(drawing.told)) {
        told.example = example;
        told.out = [said];
      }
      state.storage.sql.exec(
        "UPDATE drawn_works SET drawn = ? WHERE work = ?",
        JSON.stringify(drawing),
        booking
      );
    });
    const text = JSON.stringify(await adminSnapshot());
    // With Grasp staff access off, the admin gets no snapshot at all.
    const { api: admin } = await signedInApi(idp, "admin");
    await keepStaffOut(admin);
    expect({
      example: text.includes(example),
      said: text.includes(said),
      drawn: text.includes('"drawn":{'),
      outside: await outcome(adminSnapshot()),
    }).toStrictEqual({
      example: false,
      said: false,
      drawn: true,
      outside: "Error: The snapshot wasn't read (403)",
    });
  });

  it("knows a piece of work under the organization's own rules, and counts one as known by hand", async () => {
    const { ids, booking } = await drawn();
    // Two of the three who do it talked: too few under the starting rules,
    // enough under rules that ask two and take any share of new facts.
    const starting = await knownOf(ids.team, booking);
    const shareAtStart = await workShare();
    const events = await auditedDuring(async () => {
      await adminCommands().setRules({
        ...STARTING_ORG_RULES,
        people: 2,
        minInterviews: 2,
        stopShare: 1,
      });
    });
    const byRules = await knownOf(ids.team, booking);
    await adminCommands().setRules(null);
    const reset = await knownOf(ids.team, booking);
    await adminCommands().countAsKnown(booking, true);
    const byHand = await knownOf(ids.team, booking);
    const shareByHand = await workShare();
    const {
      works: { counted },
    } = await adminSnapshot();
    await adminCommands().countAsKnown(booking, false);
    const left = await knownOf(ids.team, booking);
    expect({
      starting,
      byRules,
      reset,
      byHand,
      counted: counted.includes(booking),
      // One of the company's two counts towards what Grasp knows.
      shares: [shareAtStart, shareByHand],
      left,
      audited: events.map(({ action, detail }) => [action, detail.people]),
      invalid: await outcome(
        adminCommands().setRules({ ...STARTING_ORG_RULES, people: 0 })
      ),
      unknown: await outcome(adminCommands().countAsKnown("nothing", true)),
    }).toStrictEqual({
      starting: { state: "mapping", byHand: false },
      byRules: { state: "complete", byHand: false },
      reset: { state: "mapping", byHand: false },
      byHand: { state: "complete", byHand: true },
      counted: true,
      shares: [0, 0.5],
      left: { state: "mapping", byHand: false },
      audited: [
        ["admin.command", undefined],
        ["onboarding.rules.set", 2],
      ],
      // A command the admin couldn't have made is refused whole.
      invalid: "request.forbidden",
      unknown: "onboarding.no_work",
    });
  });

  it("wakes by itself to deliver that one was counted by hand", async () => {
    const { booking } = await drawn();
    const store = onboardingStore(env);
    // As in an object nothing else has to wake.
    await runInDurableObject(store, async (_instance, state) => {
      await state.storage.deleteAlarm();
    });
    await adminCommands().countAsKnown(booking, true);
    const wakesAt = await runInDurableObject(
      store,
      async (_instance, state) => await state.storage.getAlarm()
    );

    expect((wakesAt ?? Number.POSITIVE_INFINITY) - Date.now()).toBeLessThan(
      5001
    );
  });

  it("draws a piece of work again when staff ask, and not one nobody agreed to anything about", async () => {
    const { booking, filing } = await drawn();
    const store = onboardingStore(env);
    const before = await store.drawNext();
    await adminCommands().drawWorkAgain(booking);
    const again = reply({
      steps: [{ text: "Open the invoice in Exact." }],
      open: [],
    });
    const { result } = await answering([again], async () => [
      await store.drawNext(),
      await store.drawNext(),
    ]);
    const {
      works: { works },
    } = await adminSnapshot();
    expect({
      before,
      result,
      steps: works
        .find(({ id }) => id === booking)
        ?.drawn?.steps.map(({ text }) => text),
      nothing: await outcome(adminCommands().drawWorkAgain(filing)),
      unknown: await outcome(adminCommands().drawWorkAgain("nothing")),
    }).toStrictEqual({
      before: null,
      result: [`work:${booking}`, null],
      steps: ["Open the invoice in Exact."],
      nothing: "onboarding.nothing_to_draw",
      unknown: "onboarding.no_work",
    });
  });
});
