import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import type { ChannelMessage } from "../src/channels/webhook-steps.ts";
import { teamsMembers } from "../src/channels/writer.ts";
import { says } from "./agent-chat.ts";
import {
  connectedDirectory,
  directoryHolds,
  directoryUser,
} from "./directory.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { acmeTenant, clientOrigin } from "./sign-in-config.ts";
import {
  apiBeforeRotation,
  auditedDuring,
  entraPerson,
  signIn,
  signedIn,
  signedInApi,
  whoami,
} from "./sign-in.ts";
import {
  handTo,
  kept,
  mentionIn,
  messageFrom,
  newGroup,
  onGroupRoster,
  onRoster,
  post,
  reached,
  teamsPerson,
  watched,
} from "./teams-webhook.ts";

// The client's people known from the organization's directory, without a
// first sign-in (GRA-748, src/auth/directory-members.ts): someone writing
// on Teams whom the directory holds by the object id Teams verified is
// made a member and answered at once. The ways it could go wrong come
// first: someone taken for another by email, someone the directory no
// longer holds (or never held as one of the client's own) answered, a
// removed member made again, or an erased one once their accounts are
// gone, one person made twice when they sign in.

const idp = mockIdp();

watched();

/** Signing people in can be slow on CI. */
const setUpTime = { timeout: 60_000 };

const signInLink = `${clientOrigin}/sign-in`;

/**
 * The directory connected by an admin, holding `users`, and the
 * organization's provider answering `replies`, for everyone's chats.
 */
const directoryWith = async (
  users: Record<string, unknown>[],
  ...replies: string[]
) => {
  await directoryHolds(users);
  const { admin } = await connectedDirectory(idp);
  const provider = await fakeProvider(...replies.map((text) => says(text)));
  return { admin, provider };
};

/** The cards and lines sent in `conversation`, each as JSON. */
const sentIn = async (conversation: string): Promise<string[]> => {
  const { activities } = await reached(conversation);
  return activities
    .filter(({ type }) => type === "message")
    .map((activity) => JSON.stringify(activity));
};

/** Who Grasp has under the Entra object id `oid`: users and their addresses. */
const usersWith = async (oid: string) => {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT users.id AS userId, users.email AS email
       FROM accounts JOIN users ON users.id = accounts.user_id
      WHERE accounts.oid = ?`
  )
    .bind(oid)
    .all<{ userId: string; email: string }>();
  return results;
};

describe("someone the directory holds", setUpTime, () => {
  it("is answered on their first message, with no sign-in, as one member however often they write", async () => {
    const oid = crypto.randomUUID();
    const { provider } = await directoryWith(
      [directoryUser({ id: oid, displayName: "Daan Bakker" })],
      "Sixteen weeks.",
      "You're welcome."
    );
    const person = teamsPerson(oid);

    const events = await auditedDuring(async () => {
      await post(messageFrom(person, { text: "How long is parental leave?" }));
    });
    await post(messageFrom(person, { text: "Thanks!" }));

    const users = await usersWith(oid);
    const [made] = users;
    const sent = await sentIn(person.conversation);
    expect({
      made: users.length,
      kept: await kept(person.conversation),
      answers: provider.requests.length,
      link: sent.some((each) => each.includes(signInLink)),
      recorded: events
        .filter(({ action }) => action === "member.joined_from_directory")
        .map(({ actor, target }) => ({ actor, target })),
    }).toStrictEqual({
      made: 1,
      kept: [{ platform: "teams", userId: made?.userId }],
      answers: 2,
      link: false,
      recorded: [
        {
          actor: { type: "system" },
          target: { type: "user", id: made?.userId },
        },
      ],
    });
  });

  it("is answered on their first mention in a group chat, where nobody the directory holds is an outsider", async () => {
    const [daan, lisa] = [crypto.randomUUID(), crypto.randomUUID()];
    await directoryWith(
      [directoryUser({ id: daan }), directoryUser({ id: lisa })],
      "Hello Daan."
    );
    const people = { daan: teamsPerson(daan), lisa: teamsPerson(lisa) };
    // Daan is a member by now, who never signed in; Lisa is one with this.
    await post(messageFrom(people.daan, { text: "Hi" }));
    const group = newGroup();
    await onGroupRoster(group, [
      { person: people.daan },
      { person: people.lisa },
    ]);
    const handed: Pick<ChannelMessage, "userId" | "place">[] = [];
    await handTo(
      mentionIn(people.lisa, group, "What's new?"),
      async ({ userId, place }) => {
        handed.push({ userId, place });
        await Promise.resolve();
      }
    );

    const [made, asked] = [await usersWith(daan), await usersWith(lisa)];
    const members = [...made, ...asked].map(({ userId }) => userId);
    const [first] = handed;
    expect({
      times: handed.length,
      userId: first?.userId,
      members:
        first?.place.kind === "direct"
          ? null
          : first?.place.audience.members.toSorted(),
      outsiders:
        first?.place.kind === "direct" ? null : first?.place.audience.outsiders,
    }).toStrictEqual({
      times: 1,
      userId: asked[0]?.userId,
      members: members.toSorted(),
      outsiders: false,
    });
    expect(members).toHaveLength(2);
  });

  it("is that same member from their first Microsoft sign-in on, with their own address", async () => {
    const oid = crypto.randomUUID();
    const { provider } = await directoryWith(
      [directoryUser({ id: oid, displayName: "Lisa Jansen" })],
      "Hello Lisa.",
      "Hello again."
    );
    const person = teamsPerson(oid);
    await post(messageFrom(person, { text: "Hi" }));
    const [made] = await usersWith(oid);

    // The object ID in another case than Teams gives it in.
    const claims = entraPerson(acmeTenant, "acme.test", {
      oid: oid.toUpperCase(),
    });
    const session = await signedIn(idp, "microsoft", claims);
    await post(messageFrom(person, { text: "Hi again" }));

    const signedInAs = await whoami(session);
    const inGroup = await teamsMembers(env, [oid]);
    expect({
      signedInAs: signedInAs.userId,
      // Known in a group chat too, by the ID as Teams gives it.
      inGroup: inGroup.get(oid),
      users: await usersWith(oid.toUpperCase()),
      kept: await kept(person.conversation),
      answers: provider.requests.length,
    }).toStrictEqual({
      signedInAs: made?.userId,
      inGroup: made?.userId,
      users: [{ userId: made?.userId, email: claims.email }],
      kept: [{ platform: "teams", userId: made?.userId }],
      answers: 2,
    });
  });
});

describe("someone who signed in and is no member yet", setUpTime, () => {
  it("is asked to sign in, never told they were removed, and is made no second person", async () => {
    // In the middle of their first sign-in, or there for an interview alone.
    const oid = crypto.randomUUID();
    const { provider } = await directoryWith([directoryUser({ id: oid })]);
    const userId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?1, 'Noor Smit', ?1 || '@acme.test', 1, 0, 0)"
      ).bind(userId),
      env.DB.prepare(
        "INSERT INTO accounts (id, account_id, provider_id, user_id, oid, verified_tenant, created_at, updated_at) VALUES (?1, ?1, 'microsoft', ?1, ?2, ?3, 0, 0)"
      ).bind(userId, oid.toUpperCase(), acmeTenant),
    ]);
    const person = teamsPerson(oid);
    await onRoster(person, { userRole: "user", tenantId: acmeTenant });

    await post(messageFrom(person));

    const sent = await sentIn(person.conversation);
    expect({
      answers: provider.requests.length,
      link: sent.some((each) => each.includes(signInLink)),
      removed: sent.some((each) => each.includes("no longer have access")),
      made: await usersWith(oid),
    }).toStrictEqual({ answers: 0, link: true, removed: false, made: [] });
  });
});

describe("someone the directory doesn't vouch for", setUpTime, () => {
  it("is refused once the directory no longer holds them", async () => {
    const oid = crypto.randomUUID();
    const { provider } = await directoryWith(
      [directoryUser({ id: oid })],
      "Answered.",
      "Not for you."
    );
    const person = teamsPerson(oid);
    await onRoster(person, { userRole: "user", tenantId: acmeTenant });
    await post(messageFrom(person));

    await directoryHolds([]);
    await post(messageFrom(person));

    const sent = await sentIn(person.conversation);
    expect({
      answers: provider.requests.length,
      last: sent.at(-1)?.includes(signInLink),
    }).toStrictEqual({ answers: 1, last: true });
  });

  it("isn't answered as a guest or with their account turned off, nor ever made a member", async () => {
    const [guest, disabled] = [crypto.randomUUID(), crypto.randomUUID()];
    const { provider } = await directoryWith(
      [
        directoryUser({ id: guest, userType: "Guest" }),
        directoryUser({ id: disabled, accountEnabled: false }),
      ],
      "Not for you."
    );

    for (const oid of [guest, disabled]) {
      // oxlint-disable-next-line no-await-in-loop -- one person after the other
      await post(messageFrom(teamsPerson(oid)));
    }

    expect({
      answers: provider.requests.length,
      made: [...(await usersWith(guest)), ...(await usersWith(disabled))],
    }).toStrictEqual({ answers: 0, made: [] });
  });

  it("is never taken for a member who has their email address", async () => {
    const member = await signedInApi(idp, "user");
    const oid = crypto.randomUUID();
    const { provider } = await directoryWith(
      [directoryUser({ id: oid, mail: member.person.email })],
      "Answered."
    );
    const person = teamsPerson(oid);

    await post(messageFrom(person));

    const [made] = await usersWith(oid);
    expect({
      answered: provider.requests.length,
      asMember: made?.userId === member.userId,
      email: made?.email === member.person.email,
    }).toStrictEqual({ answered: 1, asMember: false, email: false });
  });

  it("isn't made a member again once an admin removed them", async () => {
    const oid = crypto.randomUUID();
    const { admin, provider } = await directoryWith(
      [directoryUser({ id: oid })],
      "Answered.",
      "Not for you."
    );
    const person = teamsPerson(oid);
    await post(messageFrom(person));
    const [made] = await usersWith(oid);
    await admin.api.members.remove(made?.userId ?? "");

    await post(messageFrom(person));

    const sent = await sentIn(person.conversation);
    const users = await usersWith(oid);
    expect({
      answers: provider.requests.length,
      users: users.length,
      last: sent.at(-1)?.includes("You no longer have access to Grasp"),
    }).toStrictEqual({ answers: 1, users: 1, last: true });
  });

  it("isn't made a member again once an admin removed and erased them, on Teams or by signing in", async () => {
    const oid = crypto.randomUUID();
    const { admin, provider } = await directoryWith(
      [directoryUser({ id: oid, displayName: "Sanne de Vries" })],
      "Answered.",
      "Not for you."
    );
    const person = teamsPerson(oid);
    await post(messageFrom(person));
    const [made] = await usersWith(oid);
    const userId = made?.userId ?? "";
    await admin.api.members.remove(userId);
    await admin.api.members.erase(userId, "Sanne de Vries");

    // Their accounts went with the erasure: to Teams and the directory
    // they are someone unknown, and their first sign-in brings an address
    // the erasure never saw.
    await post(messageFrom(person));
    const claims = entraPerson(acmeTenant, "acme.test", { oid });
    const again = await signIn(idp, "microsoft", claims);

    const sent = await sentIn(person.conversation);
    const members = await admin.api.members.list();
    expect({
      answers: provider.requests.length,
      last: sent.at(-1)?.includes("You no longer have access to Grasp"),
      session: again.session,
      members: members.filter(({ email }) => email === claims.email),
      // Refused before Better Auth wrote a user or account for them again.
      users: await usersWith(oid),
    }).toStrictEqual({
      answers: 1,
      last: true,
      session: undefined,
      members: [],
      users: [],
    });
  });

  it("isn't made a member again on Teams once staff rotated the deployment's secrets after they were erased", async () => {
    const oid = crypto.randomUUID();
    const { admin, provider } = await directoryWith(
      [directoryUser({ id: oid, displayName: "Joris Smit" })],
      "Answered.",
      "Not for you."
    );
    const person = teamsPerson(oid);
    await post(messageFrom(person));
    const [made] = await usersWith(oid);
    const userId = made?.userId ?? "";
    await admin.api.members.remove(userId);
    const erasing = await apiBeforeRotation(idp, admin.person);
    await erasing.api.members.erase(userId, "Joris Smit");

    // From here on, core runs under the rotated secrets.
    await post(messageFrom(person));

    const sent = await sentIn(person.conversation);
    expect({
      answers: provider.requests.length,
      last: sent.at(-1)?.includes("You no longer have access to Grasp"),
      users: await usersWith(oid),
    }).toStrictEqual({ answers: 1, last: true, users: [] });
  });
});
