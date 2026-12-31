import { describe, expect, it } from "vite-plus/test";

import { says } from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { acmeTenant, clientOrigin, otherTenant } from "./sign-in-config.ts";
import { entraPerson, signedIn, signedInApi, whoami } from "./sign-in.ts";
import {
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
import type { TeamsPerson } from "./teams-webhook.ts";

// One of the client's own people whom Grasp hasn't seen, writing on Teams
// (src/channels/webhook.ts): a link to the deployment's own sign-in, once a
// day, that binds nothing by itself; once they sign in with the mock IdP,
// their next message is answered, and the question they first asked with
// it. Nobody from outside the client's tenant is ever sent the link.

const idp = mockIdp();

watched();

/** Signing people in can be slow on CI. */
const setUpTime = { timeout: 60_000 };

const signInLink = `${clientOrigin}/sign-in`;

/** The cards and lines sent in `conversation`, each as JSON. */
const sentIn = async (conversation: string): Promise<string[]> => {
  const { activities } = await reached(conversation);
  return (
    activities
      .filter(({ type }) => type === "message")
      .map((activity) => JSON.stringify(activity))
      // Not the card offering their own Microsoft 365 (connect-own.ts).
      .filter((activity) => !activity.includes("/connect-microsoft"))
  );
};

/** Everything sent in `conversation`, as one text. */
const textIn = async (conversation: string): Promise<string> => {
  const sent = await sentIn(conversation);
  return sent.join(",");
};

/** Someone of the client's tenant whom Grasp hasn't seen, as Teams' roster has them. */
const newcomer = async (): Promise<TeamsPerson> => {
  const person = teamsPerson(`entra-oid-${crypto.randomUUID()}`);
  await onRoster(person, { userRole: "user", tenantId: acmeTenant });
  return person;
};

/** `oid` signs in to Grasp with the mock IdP; their chats are answered by `replies`. */
const signsIn = async (
  oid: string,
  ...replies: Parameters<typeof says>[0][]
) => {
  const session = await signedIn(
    idp,
    "microsoft",
    entraPerson(acmeTenant, "acme.test", { oid })
  );
  const { userId } = await whoami(session);
  const provider = await fakeProvider(...replies.map((text) => says(text)));
  return { userId, provider };
};

describe("one of the client's people Grasp hasn't seen", setUpTime, () => {
  it("is sent the link to the deployment's own sign-in, once a day", async () => {
    const person = await newcomer();

    await post(messageFrom(person, { locale: "nl-NL" }));
    await post(messageFrom(person));

    const sent = await sentIn(person.conversation);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(signInLink);
    expect(sent[0]).toContain("Ik ken je nog niet.");
    // The link holds nothing of theirs: no token, no id.
    expect(sent[0]).not.toContain(`${signInLink}?`);
    await expect(kept(person.conversation)).resolves.toStrictEqual([]);
  });

  it("is answered once they've signed in, the question they first asked first", async () => {
    const person = await newcomer();
    await post(messageFrom(person, { text: "How long is parental leave?" }));

    const { userId, provider } = await signsIn(
      person.aadObjectId,
      "Sixteen weeks.",
      "You're welcome."
    );
    await post(messageFrom(person, { text: "Thanks, I've signed in." }));

    await expect(kept(person.conversation)).resolves.toStrictEqual([
      { platform: "teams", userId },
    ]);
    expect(provider.requests).toHaveLength(2);
    expect(JSON.stringify(provider.requests[0]?.body)).toContain(
      "How long is parental leave?"
    );
    const sent = await sentIn(person.conversation);
    // The answers, in the order posted: not the thumbs after a streamed one.
    expect(
      sent.flatMap((each) =>
        ["Sixteen weeks.", "You're welcome."].filter((text) =>
          each.includes(text)
        )
      )
    ).toStrictEqual(["Sixteen weeks.", "You're welcome."]);
  });

  it("asks once: the question kept is answered with the next message alone", async () => {
    const person = await newcomer();
    await post(messageFrom(person, { text: "Where's the handbook?" }));
    const { provider } = await signsIn(
      person.aadObjectId,
      "In Knowledge.",
      "Hello again.",
      "Bye."
    );

    await post(messageFrom(person, { text: "Hi" }));
    await post(messageFrom(person, { text: "Bye" }));

    expect(provider.requests).toHaveLength(3);
  });

  it("answers what they asked in their direct message there alone, never in a group chat they write in first", async () => {
    const person = await newcomer();
    const secret = `Am I on the ${crypto.randomUUID().slice(0, 8)} list?`;
    await post(messageFrom(person, { text: secret }));
    const { provider } = await signsIn(
      person.aadObjectId,
      "Lunch is at noon.",
      "Not that I know of.",
      "Hello again."
    );
    const ben = await signedInApi(idp, "user");
    const benTeams = teamsPerson(String(ben.person.oid));
    const group = newGroup();
    await onGroupRoster(group, [{ person }, { person: benTeams }]);

    // Their next message: an @mention in a group chat Ben is in.
    await post(mentionIn(person, group, "What's for lunch?"));
    const inGroup = await textIn(group);
    const askedInGroup = JSON.stringify(
      provider.requests.map(({ body }) => body)
    );
    // Then their direct message: the kept question is answered there.
    await post(messageFrom(person, { text: "Hi" }));
    const inDirect = await textIn(person.conversation);

    expect({
      groupHeardIt: askedInGroup.includes(secret),
      groupAnswer: inGroup.includes("Lunch is at noon."),
      keptAnswerInGroup: inGroup.includes("Not that I know of."),
      keptAnswerInDirect: inDirect.includes("Not that I know of."),
      asked: provider.requests.length,
    }).toStrictEqual({
      groupHeardIt: false,
      groupAnswer: true,
      keptAnswerInGroup: false,
      keptAnswerInDirect: true,
      // The group's question, the kept one, and "Hi".
      asked: 3,
    });
  });

  it("keeps nothing they asked in a group chat, and asks them there to ask again once signed in", async () => {
    const person = await newcomer();
    const group = newGroup();
    await onGroupRoster(group, [{ person }]);
    await post(mentionIn(person, group, "How long is parental leave?"));
    const told = await textIn(group);
    const { provider } = await signsIn(person.aadObjectId, "Hello.");

    await post(messageFrom(person, { text: "Hi" }));

    expect({
      link: told.includes(signInLink),
      askAgain: told.includes("then ask me again"),
      promised: told.includes("answer you right after"),
      asked: provider.requests.length,
      keptReachedModel: JSON.stringify(
        provider.requests.map(({ body }) => body)
      ).includes("parental leave"),
    }).toStrictEqual({
      link: true,
      askAgain: true,
      promised: false,
      asked: 1,
      keptReachedModel: false,
    });
  });

  it("isn't known by a sign-in with another object id", async () => {
    const person = await newcomer();
    await post(messageFrom(person, { text: "What's on today?" }));
    const someoneElse = await signsIn(
      `entra-oid-${crypto.randomUUID()}`,
      "Not for you."
    );

    await post(messageFrom(person, { text: "Hello?" }));

    await expect(kept(person.conversation)).resolves.toStrictEqual([]);
    expect(someoneElse.provider.requests).toHaveLength(0);
    // The link was sent today already: nothing more.
    await expect(sentIn(person.conversation)).resolves.toHaveLength(1);
  });
});

describe("someone from outside the client's tenant", setUpTime, () => {
  it("is never sent the link, from another company or as a guest", async () => {
    const outsider = teamsPerson();
    await onRoster(outsider, { userRole: "user", tenantId: otherTenant });
    const guest = teamsPerson();
    await onRoster(guest, { userRole: "guest", tenantId: acmeTenant });

    await post(messageFrom(outsider));
    await post(messageFrom(guest));

    const sent = [
      ...(await sentIn(outsider.conversation)),
      ...(await sentIn(guest.conversation)),
    ];
    expect(sent).toHaveLength(2);
    expect(sent.some((each) => each.includes(signInLink))).toBeFalsy();
  });
});
