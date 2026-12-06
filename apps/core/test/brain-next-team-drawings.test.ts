import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { recallPassagesAs } from "../src/brain-next.ts";
import sharedLinesOnly from "../src/db/onboarding/migrations/0042_team_results_from_shared_lines.sql";
import { inJurisdiction } from "../src/durable-objects.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { setObjectEnv } from "./agent-chat.ts";
import {
  accountOfPerson,
  addressOf,
  alarmSet,
  askedOf,
  byTheAlarm,
  drawnTeam,
  erasuresFailing,
  everyone,
  handOverNow,
  idp,
  intakeOf,
  knownTo,
  markedLine,
  movedToBilling,
  noAlarm,
  openOfTickets,
  piecesOf,
  promptsHold,
  recalled,
  settled,
} from "./brain-next-interviews-harness.ts";
import { mockIdpWith } from "./idp.ts";
import { aloneInTheStore, answering, onLink } from "./interview-link.ts";
import {
  agree,
  anonymous,
  fact,
  intake,
  kept as standingOf,
  mapReply,
  mapped,
  openLink,
  rosterOf,
  team,
  ticketsReply,
  told,
  zendeskClaim,
} from "./onboarding-team.ts";
import type { Ids, Key } from "./onboarding-team.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";

// The team claims of the new Brain (brain-next-interviews.test.ts), for
// what a team's shared lines, its lead's map and its drawings give: drawn
// from the lines shared with the team alone, and taken out as one they
// rest on withdraws, moves or is switched off.

mockIdpWith(idp);

/** Each of the team's pieces of work on the Brain page, as an admin reads it: its name and how many drawings it shows. */
const workOnPage = async (ids: { team: string }) => {
  const admin = await signedInApi(idp, "admin");
  const { workflows } = await admin.api.brain.read();
  return workflows
    .filter(({ teamId }) => teamId === ids.team)
    .map(({ name, drawings }) => [name, drawings?.length ?? 0]);
};

/** The staff list of `ids` with `keys` on it, at their own addresses, as `change` makes it. */
const savedRoster = async (
  ids: Ids,
  keys: readonly Key[],
  change: (roster: ReturnType<typeof rosterOf>) => ReturnType<typeof rosterOf>
): Promise<void> => {
  const roster = rosterOf(
    ids,
    keys,
    Object.fromEntries(keys.map((key) => [key, addressOf(ids[key])]))
  );
  await onboardingStore(env).saveRoster(change(roster), { type: "system" });
};

describe("team claims in the new Brain", { timeout: 120_000 }, () => {
  beforeEach(aloneInTheStore);

  it("put together a team's claims and drawings from the lines shared with it alone: one only counted anonymously reaches no prompt, claim, drawing, page or recall (GRA-1987)", async () => {
    const ids = await team([...everyone, "sam"], addressOf);
    await mapped(ids);
    await told(ids);
    // Sam's second line is how he works, moved by him to only counted anonymously.
    const { word, line } = markedLine("s2", "step");
    await agree(ids.sam, [
      fact("s1", "step", "Answers the phone."),
      anonymous(line),
    ]);
    const drawn = await answering(
      [ticketsReply(ids)],
      async () => await onboardingStore(env).drawNext()
    );
    const given = await intake(ids, [zendeskClaim]);
    await handOverNow();
    const max = await accountOfPerson(ids.max);
    expect({
      gave: given.gave,
      prompts: promptsHold([...drawn.requests, ...given.requests], word),
      page: JSON.stringify(await standingOf(ids)).includes(word),
      recalled: await recalled(max, word),
      claim: await recalled(max, "Zendesk", "claim"),
    }).toStrictEqual({
      gave: `brain:${ids.team}`,
      prompts: false,
      page: false,
      recalled: [],
      claim: [zendeskClaim.text],
    });
  });

  it("take nothing from interviews approved before a line had a destination: seven who told, every line only counted anonymously, give the team nothing and ask no model for it (GRA-1987)", async () => {
    const ids = await team([...everyone, "sam"], addressOf);
    await mapped(ids);
    const { word, line } = markedLine("x1", "system");
    const tellers = [ids.max, ids.mia, ids.mo, ids.noor, ids.pim, ids.rik];
    for (const person of [...tellers, ids.sam]) {
      // oxlint-disable-next-line no-await-in-loop -- one interview after another
      await agree(person, [anonymous(line)]);
    }
    const drawn = await answering(
      [ticketsReply(ids)],
      async () => await onboardingStore(env).drawNext()
    );
    const given = await intake(ids, [zendeskClaim]);
    await handOverNow();
    // The lead, who never said it: each who did finds it in their own interview alone.
    const lea = await accountOfPerson(ids.lea);
    expect({
      gave: given.gave,
      asked: given.requests.length,
      prompts: promptsHold([...drawn.requests, ...given.requests], word),
      page: await standingOf(ids),
      recalled: await recalled(lea, word),
      tellers: await Promise.all(
        tellers.map(
          async (person) => await onboardingStore(env).drawInput(person)
        )
      ),
    }).toStrictEqual({
      gave: `brain:${ids.team}`,
      asked: 0,
      prompts: false,
      page: [],
      recalled: [],
      tellers: tellers.map(() => null),
    });
  });

  /** The map's words for the team's tickets, in English and in the team's language. */
  const ticketWords = ["handling new tickets", "nieuwe tickets afhandelen"];

  /** Whether `text` holds any of the tickets' words from the map. */
  const holdsTicketWords = (text: string): boolean =>
    ticketWords.some((word) => text.includes(word));

  /** Whether `text` holds any piece of work's words from the map: the tickets' or the rota's. */
  const holdsMapWords = (text: string): boolean =>
    holdsTicketWords(text) ||
    ["planning the rota", "het rooster plannen"].some((word) =>
      text.includes(word)
    );

  it("draw nothing and give nothing from a lead's map drawn before lines had a destination: a member's new shared line draws no piece of it, no interview is asked about it, and no team result holds its words (GRA-1987)", async () => {
    const { ids, max } = await drawnTeam();
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const store = onboardingStore(env);
    const before = await askedOf(ids.mia);
    // The old drawing of the tickets, with what it left open (staff read
    // it; the next interviewer is told only what nobody said yet).
    const drawnBefore = await openOfTickets(ids.team);
    // The store as this release finds it: its map was drawn from every line
    // Lea approved, none of which had a destination.
    await runInDurableObject(store, (_, state) => {
      for (const statement of sharedLinesOnly.split(
        "--> statement-breakpoint"
      )) {
        state.storage.sql.exec(statement);
      }
    });
    await settled();
    // Max shares one more step of the tickets and approves it.
    await agree(
      ids.max,
      [
        fact("m1", "step", "Opens the ticket in Zendesk."),
        fact("m2", "system", "Tickets arrive in Zendesk."),
        fact("m3", "handoff", "Max hands billing questions to Noor."),
        fact("m4", "step", "Closes the ticket once answered."),
      ],
      1
    );
    const drawn = await answering(
      [ticketsReply(ids)],
      async () => await store.drawNext()
    );
    const given = await intake(ids, [zendeskClaim]);
    await handOverNow();
    const known = await knownTo(ids.mia);
    expect({
      before,
      drawnBefore,
      drawnAfter: await openOfTickets(ids.team),
      toldToAsk: known.includes("Nobody has said yet"),
      prompts: [...drawn.requests, ...given.requests].some(({ body }) =>
        holdsMapWords(JSON.stringify(body))
      ),
      results: holdsMapWords(JSON.stringify(await standingOf(ids))),
      asked: await askedOf(ids.mia),
      recalled: await recalled(max, "tickets", "drawing"),
    }).toStrictEqual({
      before: "nieuwe tickets afhandelen",
      drawnBefore: ["Why do some ask Noor?"],
      drawnAfter: null,
      toldToAsk: false,
      prompts: false,
      results: false,
      asked: "",
      recalled: [],
    });
  });

  it("take a lead's map out before the save that moves the line it came from to only counted anonymously commits, and draw it again from their shared lines alone, keeping no piece of the old one (GRA-1987)", async () => {
    const { ids, max } = await drawnTeam();
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const store = onboardingStore(env);
    const before = {
      page: holdsTicketWords(JSON.stringify(await standingOf(ids))),
      asked: await askedOf(ids.mia),
    };
    // Lea moves the line her map's tickets came from to only counted anonymously.
    const line = "Max, Mia and Mo handle new tickets.";
    await agree(
      ids.lea,
      [
        anonymous(fact("l1", "work", line)),
        fact(
          "l2",
          "system",
          "The team lives in Zendesk and the lead's own rota sheet."
        ),
      ],
      1
    );
    const atCommit = {
      page: holdsTicketWords(JSON.stringify(await standingOf(ids))),
      asked: await askedOf(ids.mia),
      recalled: await recalled(max, "tickets", "drawing"),
    };
    // Her map, drawn again from the line she still shares, names the rota alone.
    const rotaOnly = mapReply(ids);
    const redrawn = await answering(
      [
        {
          ...rotaOnly,
          text: JSON.stringify({
            does: "Plans the rota",
            works: [
              {
                name: "planning the rota",
                local: "het rooster plannen",
                one: "rota",
                many: "rotas",
                doers: [ids.lea],
                share: 1,
              },
            ],
          }),
        },
      ],
      async () => await store.drawNext()
    );
    expect({
      before,
      atCommit,
      prompt: redrawn.requests.some(({ body }) =>
        JSON.stringify(body).includes(line)
      ),
      pieces: await piecesOf(ids.team),
    }).toStrictEqual({
      before: { page: true, asked: "nieuwe tickets afhandelen" },
      atCommit: { page: false, asked: "", recalled: [] },
      prompt: false,
      pieces: ["planning the rota"],
    });
  });

  it("use nothing of a map once its team has no lead: a former lead's map, its line moved to only counted anonymously, reaches no interview, drawing or review (GRA-1987)", async () => {
    const { ids } = await drawnTeam();
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const store = onboardingStore(env);
    // Lea moves the line her map's tickets came from to only counted anonymously.
    await agree(
      ids.lea,
      [
        anonymous(fact("l1", "work", "Max, Mia and Mo handle new tickets.")),
        fact(
          "l2",
          "system",
          "The team lives in Zendesk and the lead's own rota sheet."
        ),
      ],
      1
    );
    // Then the admin saves the team with no lead.
    const keys: Key[] = [...everyone, "sam"];
    const roster = rosterOf(
      ids,
      keys,
      Object.fromEntries(keys.map((key) => [key, addressOf(ids[key])]))
    );
    await store.saveRoster(
      {
        ...roster,
        teams: roster.teams.map((each) => ({ ...each, lead: null })),
      },
      { type: "system" }
    );
    // Max shares one more step of the tickets.
    await agree(
      ids.max,
      [
        fact("m1", "step", "Opens the ticket in Zendesk."),
        fact("m2", "system", "Tickets arrive in Zendesk."),
        fact("m3", "handoff", "Max hands billing questions to Noor."),
        fact("m4", "step", "Closes the ticket once answered."),
      ],
      1
    );
    const drawn = await answering(
      [ticketsReply(ids)],
      async () => await store.drawNext()
    );
    const review = await store.review();
    expect({
      asked: await askedOf(ids.mia),
      prompts: drawn.requests.some(({ body }) =>
        holdsMapWords(JSON.stringify(body))
      ),
      review: holdsMapWords(JSON.stringify(review)),
      mapped: review.mapped,
    }).toStrictEqual({ asked: "", prompts: false, review: false, mapped: 0 });
  });

  it("give every member each piece of work's drawing, and take it out as a lead's withdrawal commits, every erasure failing, before core's clock", async () => {
    const { ids, max } = await drawnTeam({ eight: true });
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const before = {
      recalled: await recalled(max, "ticket", "drawing"),
      page: await workOnPage(ids),
    };
    // Lea, whose map the work was drawn on, withdraws, and every erasure
    // fails, the onboarding's own too: the drawing is out of use in the
    // Brain, and off the page, before her withdrawal commits (GRA-1748).
    const restore = await setObjectEnv(onboardingStore(env), {
      BRAIN_STORE: erasuresFailing().BRAIN_STORE,
    });
    let withdrew: boolean;
    try {
      const answer = await onLink(
        { action: "withdraw", ...(await openLink(ids.lea)) },
        erasuresFailing()
      );
      withdrew = answer.ok;
    } finally {
      await restore();
    }
    const owed = await onboardingStore(env).owedErasures({ claims: true });
    expect({
      before: { found: before.recalled.length > 0, page: before.page },
      withdrew,
      owed: owed.filter(({ kind }) => kind === "drawing").length,
      after: {
        recalled: await recalled(max, "ticket", "drawing"),
        page: await workOnPage(ids),
      },
    }).toStrictEqual({
      before: { found: true, page: [["handling new tickets", 1]] },
      withdrew: true,
      owed: 1,
      after: { recalled: [], page: [] },
    });
  });

  it("give code's recall, as an App or a workflow and as a chat's code, no drawing a member finds", async () => {
    const { ids, max } = await drawnTeam({ eight: true });
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    // As brain-recall.ts asks it (`recallFor`), before its own narrowing,
    // so the drawing's readers alone keep it out.
    const codeReads = async (company: boolean) => {
      const { items } = await recallPassagesAs(env, max, {
        question: "ticket",
        budget: { tokens: 2000 },
        personal: false,
        company,
        teams: [],
      });
      const drawings = items.filter(
        ({ source }) => source.producer === "drawing"
      );
      return drawings.length;
    };
    const found = await recalled(max, "ticket", "drawing");
    expect({
      member: found.length > 0,
      appOrWorkflow: await codeReads(true),
      chatCode: await codeReads(false),
    }).toStrictEqual({ member: true, appOrWorkflow: 0, chatCode: 0 });
  });

  it("take a drawing out as a move leaves its team six who tell, though everyone it rests on still agrees", async () => {
    const { ids, max } = await drawnTeam();
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const before = await workOnPage(ids);
    // Rik moves to another team: he still agrees to what he told.
    await savedRoster(ids, [...everyone, "sam"], (roster) => ({
      teams: [
        ...roster.teams,
        {
          id: `${ids.team}-b`,
          name: "Billing",
          lead: null,
          does: "",
          off: false,
        },
      ],
      people: roster.people.map((person) =>
        person.id === ids.rik ? { ...person, team: `${ids.team}-b` } : person
      ),
    }));
    expect({
      before,
      drawings: await recalled(max, "ticket", "drawing"),
      page: await workOnPage(ids),
    }).toStrictEqual({
      before: [["handling new tickets", 1]],
      drawings: [],
      page: [],
    });
  });

  it("take a team's drawing and claim out as someone they rest on moves to another team, though seven still tell, and leave nothing of it to their later withdrawal", async () => {
    const { ids, max } = await drawnTeam({ eight: true });
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const readNow = async () => {
      const drawings = await recalled(max, "ticket", "drawing");
      return {
        claims: await recalled(max, "Zendesk", "claim"),
        drawings: drawings.length,
        page: await workOnPage(ids),
      };
    };
    const before = await readNow();
    // Max, whom the drawing was drawn from and who backs the claim, moves
    // to Billing: Ops still has others who tell. What rests on him in Ops
    // rests on him no more (GRA-1748).
    await savedRoster(ids, [...everyone, "sam", "ada"], (roster) => ({
      teams: [
        ...roster.teams,
        {
          id: `${ids.team}-b`,
          name: "Billing",
          lead: null,
          does: "",
          off: false,
        },
      ],
      people: roster.people.map((person) =>
        person.id === ids.max ? { ...person, team: `${ids.team}-b` } : person
      ),
    }));
    const moved = await readNow();
    await onLink({ action: "withdraw", ...(await openLink(ids.max)) });
    expect({ before, moved, withdrawn: await readNow() }).toStrictEqual({
      before: {
        claims: [zendeskClaim.text],
        drawings: 1,
        page: [["handling new tickets", 1]],
      },
      moved: { claims: [], drawings: 0, page: [] },
      withdrawn: { claims: [], drawings: 0, page: [] },
    });
  });

  it("draw a team's work again without someone who moved away, and give its drawing back once it stands without them, nobody agreeing anew", async () => {
    const { ids, max } = await drawnTeam({ eight: true });
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const keys: Key[] = [...everyone, "sam", "ada"];
    // Max moves to Billing, and stays: Ops still has others who tell.
    await savedRoster(ids, keys, movedToBilling(ids, [ids.max]));
    const moved = await workOnPage(ids);
    // The work is due to be drawn again, without him; then the team's
    // next intake.
    for (let round = 0; round < 4; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one drawing at a time, as the alarm draws
      const { result } = await answering(
        [ticketsReply(ids)],
        async () => await onboardingStore(env).drawNext()
      );
      if (result === null) {
        break;
      }
    }
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const drawings = await recalled(max, "ticket", "drawing");
    const [drawn] = await onboardingStore(env).standingDrawings();
    const restingOnMax = await onboardingStore(env).sentFor(ids.max);
    expect({
      moved,
      drawings: drawings.length,
      page: await workOnPage(ids),
      // Drawn from those in Ops now: never Max.
      fromMax: JSON.stringify(drawn?.drawing ?? {}).includes(ids.max),
      restsOnMax: restingOnMax.length,
    }).toStrictEqual({
      moved: [],
      drawings: 1,
      page: [["handling new tickets", 1]],
      fromMax: false,
      restsOnMax: 0,
    });
  });

  it("give a team's claims and drawing back at its next intake when someone they rest on moves back, nobody agreeing anew", async () => {
    const { ids, max } = await drawnTeam({ eight: true });
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const keys: Key[] = [...everyone, "sam", "ada"];
    await savedRoster(ids, keys, movedToBilling(ids, [ids.max]));
    await noAlarm();
    await savedRoster(ids, keys, movedToBilling(ids, []));
    const armed = await alarmSet();
    await byTheAlarm(async () => {
      const drawn = await recalled(max, "ticket", "drawing");
      return drawn.length > 0;
    });
    const drawings = await recalled(max, "ticket", "drawing");
    expect({
      armed,
      claims: await recalled(max, "Zendesk", "claim"),
      drawings: drawings.length,
      page: await workOnPage(ids),
    }).toStrictEqual({
      armed: true,
      claims: [zendeskClaim.text],
      drawings: 1,
      page: [["handling new tickets", 1]],
    });
  });

  it("take a drawing out as its team's lead is replaced on the list: its map was the old lead's", async () => {
    const { ids, max } = await drawnTeam({ eight: true });
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const before = await workOnPage(ids);
    await savedRoster(ids, [...everyone, "sam", "ada"], (roster) => ({
      ...roster,
      teams: roster.teams.map((each) => ({ ...each, lead: ids.max })),
    }));
    expect({
      before,
      drawings: await recalled(max, "ticket", "drawing"),
      page: await workOnPage(ids),
    }).toStrictEqual({
      before: [["handling new tickets", 1]],
      drawings: [],
      page: [],
    });
  });

  it("take a switched-off team's claims and drawings out as the save commits, and note them again at its next intake once it takes part again, nobody agreeing anew", async () => {
    const { ids, max } = await drawnTeam({ eight: true });
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const keys: Key[] = [...everyone, "sam", "ada"];
    const readNow = async () => {
      const drawings = await recalled(max, "ticket", "drawing");
      return {
        claims: await recalled(max, "Zendesk", "claim"),
        drawings: drawings.length,
        page: await workOnPage(ids),
      };
    };
    const before = await readNow();
    await savedRoster(ids, keys, (roster) => ({
      ...roster,
      teams: roster.teams.map((each) => ({ ...each, off: true })),
    }));
    const off = await readNow();
    // Taking part again, confirmed, and nobody agreeing anew: the next
    // intake.
    await noAlarm();
    await savedRoster(ids, keys, (roster) => roster);
    const armed = await alarmSet();
    await byTheAlarm(async () => {
      const drawn = await recalled(max, "ticket", "drawing");
      return drawn.length > 0;
    });
    const again = await readNow();
    expect({ before, off, armed, again }).toStrictEqual({
      before: {
        claims: [zendeskClaim.text],
        drawings: 1,
        page: [["handling new tickets", 1]],
      },
      off: { claims: [], drawings: 0, page: [] },
      armed: true,
      again: {
        claims: [zendeskClaim.text],
        drawings: 1,
        page: [["handling new tickets", 1]],
      },
    });
  });

  it("bring nothing of a switched-off team back while switching it on again waits for the admin's confirmation, and show it at the next intake once confirmed, with nothing else changed", async () => {
    const { ids, max } = await drawnTeam({ eight: true });
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const keys: Key[] = [...everyone, "sam", "ada"];
    const listOf = () =>
      rosterOf(
        ids,
        keys,
        Object.fromEntries(keys.map((key) => [key, addressOf(ids[key])]))
      );
    const readNow = async () => {
      const drawings = await recalled(max, "ticket", "drawing");
      return {
        claims: await recalled(max, "Zendesk", "claim"),
        drawings: drawings.length,
        page: await workOnPage(ids),
      };
    };
    /** Sam agrees to more, the work is drawn again, and the team's next intake runs. */
    const nextIntake = async (version: number) => {
      await agree(
        ids.sam,
        [
          fact("s1", "step", "Answers the phone."),
          fact("s2", "step", "Logs the call."),
        ],
        version
      );
      await answering(
        [ticketsReply(ids)],
        async () => await onboardingStore(env).drawNext()
      );
      await intakeOf(ids, [zendeskClaim]);
      await handOverNow();
    };
    // Confirmed off; then switched on again in a save not confirmed.
    await savedRoster(ids, keys, (roster) => ({
      ...roster,
      teams: roster.teams.map((each) => ({ ...each, off: true })),
    }));
    await onboardingStore(env).saveRoster(
      listOf(),
      { type: "system" },
      { confirmed: false }
    );
    await nextIntake(1);
    const unconfirmed = await readNow();
    // The admin confirms it, and nothing else changes: the clock's next
    // intake notes the team's results.
    await noAlarm();
    await onboardingStore(env).saveRoster(listOf(), { type: "system" });
    const armed = await alarmSet();
    await byTheAlarm(async () => {
      const drawn = await recalled(max, "ticket", "drawing");
      return drawn.length > 0;
    });
    expect({ unconfirmed, armed, confirmed: await readNow() }).toStrictEqual({
      unconfirmed: { claims: [], drawings: 0, page: [] },
      armed: true,
      confirmed: {
        claims: [zendeskClaim.text],
        drawings: 1,
        page: [["handling new tickets", 1]],
      },
    });
  });

  it("give a team's results back at the clock's next intake when the Brain refused its switch-off, with nothing else changed", async () => {
    const { ids, max } = await drawnTeam({ eight: true });
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const keys: Key[] = [...everyone, "sam", "ada"];
    const readNow = async () => {
      const drawings = await recalled(max, "ticket", "drawing");
      return {
        claims: await recalled(max, "Zendesk", "claim"),
        drawings: drawings.length,
        page: await workOnPage(ids),
      };
    };
    // The Brain's store restores, so it takes nothing out of use: the
    // switch-off is refused whole, its team's results already marked.
    const shared = inJurisdiction(env, env.BRAIN_STORE).getByName("brain");
    const restore = `restore-${unique()}`;
    await runInDurableObject(shared, (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO restores (export, checked, part, restored, state, started_at) VALUES (?, 0, 0, 0, 'running', ?)",
        restore,
        Date.now()
      );
    });
    await noAlarm();
    const refused = await outcome(
      savedRoster(ids, keys, (roster) => ({
        ...roster,
        teams: roster.teams.map((each) => ({ ...each, off: true })),
      }))
    );
    const armed = await alarmSet();
    const { roster } = await onboardingStore(env).view();
    const off = roster?.teams.find(({ id }) => id === ids.team)?.off;
    await runInDurableObject(shared, (_, state) => {
      state.storage.sql.exec("DELETE FROM restores WHERE export = ?", restore);
    });
    await byTheAlarm(async () => {
      const drawn = await recalled(max, "ticket", "drawing");
      return drawn.length > 0;
    });
    expect({
      refused: refused === "ok" ? "saved" : "refused",
      armed,
      off,
      again: await readNow(),
    }).toStrictEqual({
      refused: "refused",
      armed: true,
      off: false,
      again: {
        claims: [zendeskClaim.text],
        drawings: 1,
        page: [["handling new tickets", 1]],
      },
    });
  });

  it("take a drawing out as a backer's withdrawal commits, for the Brain and the page alike", async () => {
    const { ids, max } = await drawnTeam({ eight: true });
    await intakeOf(ids, [zendeskClaim]);
    await handOverNow();
    const before = await recalled(max, "ticket", "drawing");
    await onLink({ action: "withdraw", ...(await openLink(ids.pim)) });
    expect({
      before: before.length > 0,
      recalled: await recalled(max, "ticket", "drawing"),
      page: await workOnPage(ids),
    }).toStrictEqual({ before: true, recalled: [], page: [] });
  });
});
