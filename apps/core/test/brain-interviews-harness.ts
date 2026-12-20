import { brainOf, personalBrainOf } from "@grasp-os/brain/contract";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";
import { z } from "zod";

import { drainObjectOutbox } from "../src/audit-outbox.ts";
import {
  addSource,
  listSourcesAs,
  listVersionsAs,
  recallAs,
  workBrain,
} from "../src/brain/index.ts";
import { producersOf, relayHandOvers } from "../src/brain/source-producers.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { settleOnboardingBrain } from "../src/onboarding/brain-bridge.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { Onboarding } from "../src/onboarding/store.ts";
import { createIdp } from "./fake-idp.ts";
import { accountOf, answering, answeringWith } from "./interview-link.ts";
import { objectIn } from "./loaded-object.ts";
import {
  agree,
  claimsReply,
  fact,
  intake,
  mapped,
  openLink,
  team,
  ticketsReply,
  told,
  zendeskClaim,
} from "./onboarding-team.ts";
import type { Ids, Key, rosterOf } from "./onboarding-team.ts";
import { acmeTenant } from "./sign-in-config.ts";
import {
  entraPerson,
  signedIn,
  unique,
  whoami,
  withSignIn,
} from "./sign-in.ts";

// Each interview in the new Brain, readable by the person interviewed
// alone (GRA-1790), and the team claims of how they work, from the first
// who told it (GRA-1987),
// readable by their team (GRA-1741): from the threat model on GRA-1790.
// The ways it can fail, tried here:
//
// - An admin edits someone's address on the list after their link went
//   out, signs in with it, and reads their interview.
// - Anyone but the person (a team-mate, an admin) recalls a word of it.
// - The company's audit log telling the moment someone finished or changed
//   their interview: nothing of it is in that log.
// - A withdrawal, an edit, a new start or core's erasure leaving
//   their words in the Brain.
// - The same interview handed over twice, as two sources, also when a
//   drain is cut off and runs again.
// - A link that went to a wrong address first, and was opened there:
//   after staff's new start, that account reads nothing of what came
//   after, and the link opens for the address the list has now.
// - A claim four people back reaching the Brain at all; a claim the fifth
//   backer's withdrawal leaves at four still readable, as history or
//   otherwise; claims in a team so small its readers know who said them.
// - A race: an intake whose backers change meanwhile, a claim dropped or
//   an interview withdrawn while its add is in flight.

export const idp = createIdp();

/** Everyone on the team's list. */
export const everyone: readonly Key[] = [
  "lea",
  "max",
  "mia",
  "mo",
  "noor",
  "pim",
  "rik",
];

/** An address on the list, from a person's id. */
export const addressOf = (person: string): string => `${person}@acme.test`;

/** Signs in with `email` as a member; answers their user id. */
export const signsIn = async (
  email: string,
  role: "admin" | "user" = "user"
): Promise<string> => {
  const session = await signedIn(
    idp,
    "microsoft",
    entraPerson(acmeTenant, "acme.test", { email }),
    { coreEnv: withSignIn({ admins: [email] }) }
  );
  const { userId } = await whoami(session);
  if (role !== "admin") {
    await env.DB.prepare("UPDATE members SET role = ? WHERE user_id = ?")
      .bind(role, userId)
      .run();
  }
  return userId;
};

/**
 * Core's env with the Brain's stores held at each call of `method` whose
 * argument `holds` names (what `arrived` then gives): `arrived` once one is
 * in flight, which waits for `release`.
 */
const holdingCalls = (
  method: string,
  holds: (argument: unknown) => string | undefined
) => {
  const released = Promise.withResolvers<boolean>();
  const arrived = Promise.withResolvers<string>();
  const stubOf = <T extends object>(stub: T): T =>
    new Proxy(stub, {
      get: (target, name): unknown => {
        const member: unknown = Reflect.get(target, name);
        if (typeof member !== "function") {
          return member;
        }
        // An RPC stub's members are its own: called with Reflect, never
        // through `call` or `bind`, which it would take for methods.
        if (name !== method) {
          return (...given: unknown[]): unknown =>
            Reflect.apply(member, target, given);
        }
        return async (argument: unknown): Promise<unknown> => {
          const named = holds(argument);
          if (named !== undefined) {
            arrived.resolve(named);
            await released.promise;
          }
          const answer: unknown = await Reflect.apply(member, target, [
            argument,
          ]);
          return answer;
        };
      },
    });
  const namespaceOf = <T extends object>(namespace: T): T =>
    new Proxy(namespace, {
      get: (target, name): unknown => {
        const member: unknown = Reflect.get(target, name);
        if (typeof member !== "function") {
          return member;
        }
        if (name !== "jurisdiction" && name !== "getByName") {
          return (...given: unknown[]): unknown =>
            Reflect.apply(member, target, given);
        }
        return (argument: unknown): unknown => {
          const made: unknown = Reflect.apply(member, target, [argument]);
          if (typeof made !== "object" || made === null) {
            return made;
          }
          return name === "jurisdiction" ? namespaceOf(made) : stubOf(made);
        };
      },
    });
  const held: Env = { ...env, BRAIN_STORE: namespaceOf(env.BRAIN_STORE) };
  return {
    env: held,
    arrived: arrived.promise,
    release: () => {
      released.resolve(true);
    },
  };
};

/** Core's env with the Brain's stores held at each add of a source `holds` picks (`holdingCalls`). */
export const holdingAdds = (holds: (source: string) => boolean) =>
  holdingCalls("addSource", (added) => {
    const { source } = z.object({ source: z.string() }).parse(added);
    return holds(source) ? source : undefined;
  });

/**
 * Core's env with the Brain's shared store held at its first search for a
 * read (`find`): the reader is decided, its statement not run yet.
 */
export const holdingFinds = () => {
  let first = true;
  return holdingCalls("find", () => {
    const now = first;
    first = false;
    return now ? "find" : undefined;
  });
};

/** Most calls a link takes a minute (the store's `linkCallsPerMinute`). */
export const linkCallsPerMinute = 60;

/** Restarts the onboarding's object, as a deploy does: what it held in memory is gone. */
export const restartOnboarding = async (): Promise<void> => {
  await runInDurableObject(onboardingStore(env), (_, state) => {
    state.abort("Restarted by the test");
  }).catch(() => {
    // Aborting fails the call that aborted: that is the restart.
  });
};

/**
 * Core's env with every erasure in the Brain's stores failing, as when the
 * Brain is out of reach: what an inline erasure, or the clock's, leaves.
 */
/** A store's stub whose every erasure fails. */
const failingErasuresOf = <T extends object>(stub: T): T =>
  new Proxy(stub, {
    get: (target, name): unknown => {
      const member: unknown = Reflect.get(target, name);
      if (typeof member !== "function") {
        return member;
      }
      if (name === "eraseSource") {
        return async (): Promise<never> => {
          await Promise.resolve();
          throw new Error("The Brain is out of reach.");
        };
      }
      return (...given: unknown[]): unknown =>
        Reflect.apply(member, target, given);
    },
  });

export const erasuresFailing = (): Env => {
  const namespaceOf = <T extends object>(namespace: T): T =>
    new Proxy(namespace, {
      get: (target, name): unknown => {
        const member: unknown = Reflect.get(target, name);
        if (typeof member !== "function") {
          return member;
        }
        if (name !== "jurisdiction" && name !== "getByName") {
          return (...given: unknown[]): unknown =>
            Reflect.apply(member, target, given);
        }
        return (argument: unknown): unknown => {
          const made: unknown = Reflect.apply(member, target, [argument]);
          if (typeof made !== "object" || made === null) {
            return made;
          }
          return name === "jurisdiction"
            ? namespaceOf(made)
            : failingErasuresOf(made);
        };
      },
    });
  return { ...env, BRAIN_STORE: namespaceOf(env.BRAIN_STORE) };
};

/** The queue's clock across the files: only forward, as core's clock goes. */
export const clock = { at: Date.now() };

/**
 * Hands over what the onboarding noted, as core does: its outbox drained
 * (which notes each hand-over), the hand-overs relayed to the Brain's
 * queue, and the Brain ticked with core's producers, through `into`.
 */
export const handOverNow = async (into: Env = env): Promise<void> => {
  await runInDurableObject(onboardingStore(env), async (_, state) => {
    await drainObjectOutbox(env, state.storage.sql, 0);
  });
  await relayHandOvers(env);
  clock.at = Math.max(clock.at, Date.now()) + 1;
  await workBrain(into, new Date(clock.at), producersOf(into));
};

/** Where the Brain keeps the source `key`: its state in the shared store and in `person`'s own. */
export const keptIn = async (key: string, person: string) => {
  const stores = inJurisdiction(env, env.BRAIN_STORE);
  const [shared, own] = await Promise.all([
    brainOf(stores).keyState(key),
    personalBrainOf(stores, person).keyState(key),
  ]);
  return { shared, own };
};

/** The key of `userId`'s own interview in the Brain, as they list it. */
export const interviewKeyOf = async (userId: string): Promise<string> => {
  const { sources } = await listSourcesAs(env, userId);
  const interview = sources.find(
    ({ source }) => source.producer === "interview"
  );
  if (interview === undefined) {
    throw new Error("No interview is listed.");
  }
  return `interview:${interview.source.id}`;
};

/** Most teams an earlier test of this file can leave due before a claim test's own. */
const teamsDueMax = 20;

/**
 * Gives the Brain each team due until `ids`' team, with the model putting
 * `claims` together: earlier tests of this file leave their teams due.
 */
export const intakeOf = async (
  ids: { team: string },
  claims: Parameters<typeof intake>[1]
): Promise<void> => {
  for (let round = 0; round < teamsDueMax; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one team at a time, as the alarm gives them
    const { gave } = await intake(ids, claims);
    if (gave === `brain:${ids.team}`) {
      return;
    }
    if (gave === null) {
      throw new Error("The team was never due.");
    }
  }
  throw new Error(`The team wasn't given within ${teamsDueMax} teams due.`);
};

/** Whether the onboarding's alarm is set. */
export const alarmSet = async (): Promise<boolean> => {
  const at = await runInDurableObject(
    onboardingStore(env),
    async (_instance, state) => await state.storage.getAlarm()
  );
  return at !== null;
};

/** The onboarding closed (its plan ended a fortnight ago), every link out, and no alarm set: nothing would set one again by itself. */
export const noAlarm = async (): Promise<void> => {
  const ended = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  await onboardingStore(env).savePlan(
    { start: ended, days: 14 },
    { type: "system" }
  );
  await runInDurableObject(onboardingStore(env), async (_instance, state) => {
    await state.storage.deleteAlarm();
  });
};

/**
 * Runs the onboarding's alarm as its timer would, each run a model
 * answering any team's claims, and hands over what it noted, until `done`
 * says so: never an intake asked for directly. Earlier tests of this file
 * leave their teams due too.
 */
export const byTheAlarm = async (
  done: () => Promise<boolean>
): Promise<void> => {
  for (let run = 0; run < teamsDueMax; run += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one run at a time, as the timer runs it
    await answeringWith(claimsReply([zendeskClaim]), async () => {
      await runInDurableObject(onboardingStore(env), async (instance) => {
        await Onboarding.prototype.alarm.call(objectIn(instance));
      });
    });
    // oxlint-disable-next-line no-await-in-loop -- one run at a time
    await handOverNow();
    // oxlint-disable-next-line no-await-in-loop -- one run at a time
    if (await done()) {
      return;
    }
  }
};

/** What `userId` recalls of `word`, of sources of `producer` or any: the texts found. */
export const recalled = async (
  userId: string,
  word: string,
  producer?: string
): Promise<string[]> => {
  const { items } = await recallAs(env, userId, {
    question: word,
    budget: { tokens: 2000 },
    personal: true,
  });
  return items
    .filter(
      ({ source }) => producer === undefined || source.producer === producer
    )
    .map(({ text }) => text)
    .filter((text) => text.includes(word));
};

/**
 * What someone who isn't a member reads of a team's claim: core refuses
 * them before anything is read (`permission.person_inactive`), so
 * `refused`; anything else they got, as recalled.
 */
export const readByNonMember = async (
  userId: string
): Promise<string[] | string> => {
  try {
    return await recalled(userId, "Zendesk", "claim");
  } catch (error) {
    if (permissionErrors.codeOf(error) === "permission.person_inactive") {
      return "refused";
    }
    throw error;
  }
};

/** The team claims `userId` may read: listed, each with every version of it they may read. */
export const claimsOf = async (userId: string) => {
  const { sources } = await listSourcesAs(env, userId);
  const claims = sources.filter(({ source }) => source.producer === "claim");
  return await Promise.all(
    claims.map(async ({ source }) => {
      const { versions } = await listVersionsAs(env, userId, { source });
      return { source, versions: versions.map(({ version }) => version) };
    })
  );
};

/**
 * Core's clock, as it runs every minute: what the onboarding owes the new
 * Brain settled (erasures, then interviews to add), and the hand-overs of
 * team claims taken to the Brain.
 */
export const settled = async (): Promise<void> => {
  await settleOnboardingBrain(env);
  await handOverNow();
};

/** `person`'s account: the one their link opened under, signed in as them. */
export const accountOfPerson = async (person: string): Promise<string> =>
  await accountOf(await openLink(person));

/** An interview added for `readers`, as a producer that got them wrong would: `added`, or why it was refused. */
export const interviewAddedFor = async (
  readers: Parameters<typeof addSource>[1]["readers"]
): Promise<string> =>
  await addSource(env, {
    source: { producer: "interview", id: crypto.randomUUID() },
    change: crypto.randomUUID(),
    text: `Approved facts ${unique()}`,
    readers,
  })
    .then(() => "added")
    .catch(String);

/** The staff list of `ids` with the people `movers` in Billing, a team of their own. */
export const movedToBilling =
  (ids: Ids, movers: readonly string[]) =>
  (roster: ReturnType<typeof rosterOf>): ReturnType<typeof rosterOf> => ({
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
      movers.includes(person.id) ? { ...person, team: `${ids.team}-b` } : person
    ),
  });

/**
 * The team's intake running again and held at its model call, inside the
 * store's Brain work (`#withBrain`), until `release`: Ada says more, so
 * the team is due, and its drawing is done first. The model then puts
 * `claims` together.
 */
export const heldIntake = async (
  ids: Ids,
  claims: Parameters<typeof claimsReply>[0] = [zendeskClaim]
) => {
  const store = onboardingStore(env);
  await agree(
    ids.ada,
    [
      fact("a1", "step", "Closes the day's tickets."),
      fact("a2", "step", "Files the day's notes."),
    ],
    1
  );
  await answering([ticketsReply(ids)], async () => await store.drawNext());
  const arrived = Promise.withResolvers<null>();
  const released = Promise.withResolvers<null>();
  const reply = claimsReply(claims);
  const intaking = answeringWith(
    async (requests) => {
      arrived.resolve(null);
      await released.promise;
      return reply(requests);
    },
    async () => await store.intakeNext()
  );
  const first = await Promise.race([
    arrived.promise.then(() => "held"),
    intaking.then(({ result }) => `given ${result}`),
  ]);
  expect(first).toBe("held");
  return {
    release: async () => {
      released.resolve(null);
      await intaking;
    },
  };
};

/** Waits until `done` reads true of the onboarding's store: a request's own transaction landed. */
export const landed = async (
  done: (sql: SqlStorage) => boolean
): Promise<void> => {
  await vi.waitFor(
    async () => {
      const yes = await runInDurableObject(onboardingStore(env), (_, state) =>
        done(state.storage.sql)
      );
      if (!yes) {
        throw new Error("Not landed yet");
      }
    },
    { timeout: 10_000, interval: 10 }
  );
};

export const interviewGone = (person: string) => (sql: SqlStorage) =>
  sql.exec("SELECT person FROM interviews WHERE person = ?", person).toArray()
    .length === 0;

/** A word nobody else's line holds, and a line of `tag` that holds it. */
export const markedLine = (id: string, tag: Parameters<typeof fact>[1]) => {
  const word = `marked${unique().replaceAll("-", "")}`;
  return { word, line: fact(id, tag, `Checks every ticket in ${word}.`) };
};

/** Whether any of `requests` reached the model with `word` in it. */
export const promptsHold = (
  requests: readonly { body: unknown }[],
  word: string
) => requests.some(({ body }) => JSON.stringify(body).includes(word));

/** The piece of work `person`'s interview asks them about, in their team's language. */
export const askedOf = async (person: string): Promise<string | undefined> => {
  const context = await onboardingStore(env).contextOf(person);
  return context?.work;
};

/** What a turn of `person`'s interview knows already (`TurnContext.known`). */
export const knownTo = async (person: string): Promise<string> => {
  const context = await onboardingStore(env).contextOf(person);
  return context?.known ?? "";
};

/** What the tickets' drawing left open, as staff read it; null without a drawing. */
export const openOfTickets = async (
  teamId: string
): Promise<string[] | null> => {
  const pieces = await onboardingStore(env).teamWorks(teamId);
  const tickets = pieces.find(({ name }) => name === "handling new tickets");
  return tickets?.drawn?.open ?? null;
};

/** The names of a team's pieces of work, as Grasp's staff read them. */
export const piecesOf = async (teamId: string): Promise<string[]> => {
  const pieces = await onboardingStore(env).teamWorks(teamId);
  return pieces.map(({ name }) => name);
};

/** Sam says more and approves it, and the team's work is drawn again: the team is due for another intake. */
export const dueAgain = async (ids: Ids): Promise<void> => {
  await agree(
    ids.sam,
    [
      fact("s1", "step", "Answers the phone."),
      fact("s2", "step", "Logs the call."),
    ],
    1
  );
  await answering(
    [ticketsReply(ids)],
    async () => await onboardingStore(env).drawNext()
  );
};

/**
 * A team through the onboarding, its tickets drawn, Max signed in to his
 * account: seven who told their own work (Sam too, a step of his own)
 * unless `small`, and then six; eight with `eight`.
 */
export const drawnTeam = async ({
  small = false,
  drained = false,
  eight = false,
} = {}) => {
  const seven: Key[] = [...everyone, "sam"];
  const larger: Key[] = eight ? [...seven, "ada"] : seven;
  const keys: readonly Key[] = small ? everyone : larger;
  const ids = await team(keys, addressOf);
  await mapped(ids);
  await told(ids);
  if (!small) {
    await agree(ids.sam, [fact("s1", "step", "Answers the phone.")]);
  }
  if (eight) {
    await agree(ids.ada, [fact("a1", "step", "Closes the day's tickets.")]);
  }
  // With `drained`, every other team due is given first, before this
  // one's work is drawn: the next intake is this team's.
  const rounds = drained ? teamsDueMax : 0;
  for (let round = 0; round < rounds; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one team at a time
    const { result } = await answeringWith(
      claimsReply([zendeskClaim]),
      async () => await onboardingStore(env).intakeNext()
    );
    if (result === null) {
      break;
    }
  }
  await answering(
    [ticketsReply(ids)],
    async () => await onboardingStore(env).drawNext()
  );
  const max = await accountOfPerson(ids.max);
  return { ids, max };
};
