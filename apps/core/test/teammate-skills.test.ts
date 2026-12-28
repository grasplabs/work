import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { addSource } from "../src/brain/index.ts";
import { teammateObject } from "../src/platform/durable-objects.ts";
import { newTeam } from "./admin-teams.ts";
import { newSource } from "./brain-leaks-harness.ts";
import { answering, withEnv } from "./chat-env-faults.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { signedInApi } from "./sign-in.ts";
import { answerFor, reviewed, setup, work } from "./teammate-review.ts";

// A reply follows what an admin approved for the whole company, and only
// that. It could go wrong by using what someone else may not read, by
// forcing a skill on a mail that has nothing to do with it, or by telling a
// customer how the company works inside.
const idp = mockIdp();
type Owner = Awaited<ReturnType<typeof signedInApi>>;

const skill = (
  name: string,
  description: string,
  says: string,
  more = ""
): string =>
  `---\nname: ${name}\ndescription: ${description}\n${more}---\n\n${says}`;

/** Shares `text` as the company's, or as a team's, and has an admin approve it. */
const approved = async (
  owner: Owner,
  admin: Owner,
  name: string,
  text: string,
  audience: "company" | { team: string } = "company"
) => {
  const { version } = await owner.api.skills.save(text);
  const share = await owner.api.skills.share(name, version, audience);
  await admin.api.skills.approve(share.id);
  await owner.api.skills.delete(name);
};

/** A teammate of `owner`, and what it writes on a task once the model answers. */
const teammateOf = async ({ api }: Owner, backupId?: string) => {
  const { teammateId, generation } = await api.teammates.create({
    ...setup,
    ...(backupId !== undefined && { backupId }),
    key: crypto.randomUUID(),
  });
  const key = { teammateId, generation };
  return async (subject: string, task: string) => {
    const { draftId } = await api.teammates.assign({
      ...key,
      ...work,
      subject,
      task,
      key: crypto.randomUUID(),
    });
    return await reviewed(api.teammates, { ...key, draftId: draftId ?? "" });
  };
};

const inputSchema = z.object({
  context: z.object({
    skill: z
      .object({ index: z.int(), name: z.string(), text: z.string() })
      .nullable(),
  }),
});
/** The skill each request gave the model. */
const skillsGiven = ({
  requests,
}: Awaited<ReturnType<typeof fakeProvider>>) => {
  const body = z.object({
    messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
  });
  const text = z.union([
    z.string(),
    z.tuple([z.object({ text: z.string() })]).transform(([part]) => part.text),
  ]);
  return requests.map((request) => {
    const [first] = body.parse(request.body).messages;
    return inputSchema.parse(JSON.parse(text.parse(first?.content))).context
      .skill;
  });
};

describe("a reply by the company's skill", () => {
  it("writes by the company's skill for such a mail, and its card names it for as long as it can be read", async () => {
    const [owner, admin] = [
      await signedInApi(idp, "user"),
      await signedInApi(idp, "admin"),
    ];
    const steps = "Offer a repair first. A refund takes 14 days.";
    await approved(
      owner,
      admin,
      "broken-furniture",
      skill(
        "broken-furniture",
        "How we answer a customer whose chair or table arrived broken.",
        `${steps}\u{E0041}`
      )
    );
    const write = await teammateOf(owner);
    const provider = await fakeProvider(
      answerFor("We can repair it, or refund you in 14 days.", "en", {
        cited: [1],
      }),
      answerFor("Which chair is it?")
    );
    const mail = "The chair you sent arrived broken.";
    const followed = await write("My chair", mail);
    const aside = await write("My chair", `${mail} Which one was it?`);
    const key = {
      teammateId: followed.teammateId,
      generation: followed.generation,
      draftId: followed.draftId,
    };
    await admin.api.skills.retire("broken-furniture", "company");
    const later = await owner.api.teammates.draft(key);

    const shown = {
      name: "Broken furniture",
      kind: "skill",
      index: 1,
      excerpt: steps,
    };
    expect({
      given: skillsGiven(provider),
      followed: [followed.sources, followed.reasons, followed.notes],
      aside: [aside.sources, aside.reasons],
      later: [later.body, later.sources],
    }).toStrictEqual({
      given: Array.from({ length: 2 }, () => ({
        index: 1,
        name: "broken-furniture",
        text: steps,
      })),
      followed: [[{ ...shown, cited: true }], ["outside"], []],
      aside: [[{ ...shown, cited: false }], ["missing", "outside"]],
      later: ["We can repair it, or refund you in 14 days.", []],
    });
  });

  it("is given no skill that shares one word with the mail, needs an app, is for Home, a team's or the owner's alone", async () => {
    const [owner, admin] = [
      await signedInApi(idp, "user"),
      await signedInApi(idp, "admin"),
    ];
    const team = await newTeam(admin, [owner]);
    const about = "How we answer about a greenhouse with cracked glass.";
    await approved(
      owner,
      admin,
      "greenhouse-visits",
      skill("greenhouse-visits", "Plan a visit to our showroom.", "Plan it.")
    );
    await approved(
      owner,
      admin,
      "glass-lookup",
      skill(
        "glass-lookup",
        about,
        "Look it up.",
        "requires:\n  connections: [notion]\n"
      )
    );
    await approved(
      owner,
      admin,
      "glass-home",
      skill("glass-home", about, "For Home.", "home:\n  only: true\n")
    );
    await approved(
      owner,
      admin,
      "glass-team",
      skill("glass-team", about, "For the team."),
      { team }
    );
    await owner.api.skills.save(skill("glass-own", about, "My own way."));
    const write = await teammateOf(owner);
    // Citing a skill it wasn't given counts for nothing.
    const provider = await fakeProvider(
      answerFor("Which pane?", "en", { cited: [1] })
    );
    const card = await write(
      "Greenhouse",
      "The greenhouse came with cracked glass."
    );

    expect({
      given: skillsGiven(provider),
      sources: card.sources,
      reasons: card.reasons,
    }).toStrictEqual({
      given: [null],
      sources: [],
      reasons: ["missing", "outside"],
    });
  });

  it("has the mail's question embedded once for all it looks up", async () => {
    const owner = await signedInApi(idp, "user");
    const { api } = owner;
    const { teammateId, generation } = await api.teammates.create({
      ...setup,
      key: crypto.randomUUID(),
    });
    const key = { teammateId, generation };
    await fakeProvider(answerFor("Which one?"));
    let embedded = 0;
    // Refused at once: a search goes on by words, and nobody asks a second time.
    const EMBEDDER = answering(env.EMBEDDER, "embedMany", async () => {
      embedded += 1;
      return await Promise.resolve([{ kind: "refused" }]);
    });
    await withEnv(
      { stub: teammateObject(env, teammateId) },
      { EMBEDDER },
      async () => {
        const { draftId } = await api.teammates.assign({
          ...key,
          ...work,
          key: crypto.randomUUID(),
        });
        await reviewed(api.teammates, { ...key, draftId: draftId ?? "" });
      }
    );

    expect(embedded).toBe(1);
  });

  it("keeps its skill through a redraft whose instruction hides what the mail is about, and shows it to a backup", async () => {
    const [owner, backup, admin] = [
      await signedInApi(idp, "user"),
      await signedInApi(idp, "user"),
      await signedInApi(idp, "admin"),
    ];
    const steps = "Send a new battery first.";
    await approved(
      owner,
      admin,
      "clock-repairs",
      skill(
        "clock-repairs",
        "How we answer a customer whose clock stopped ticking.",
        steps
      )
    );
    const write = await teammateOf(owner, backup.userId);
    const provider = await fakeProvider(
      answerFor("We send you a battery, and you change it.", "en", {
        cited: [1],
      }),
      answerFor("We send you a battery.", "en", { cited: [1] })
    );
    const first = await write("My clock", "The clock stopped ticking.");
    const key = {
      teammateId: first.teammateId,
      generation: first.generation,
      draftId: first.draftId,
    };
    await owner.api.teammates.redraft({
      ...key,
      revision: first.revision,
      // Longer than a search counts words.
      instruction: Array.from(
        { length: 90 },
        (_, at) => `brevity${String(at)}`
      ).join(" "),
    });
    const { body } = await reviewed(owner.api.teammates, key);
    const { sources } = await backup.api.teammates.draft(key);

    expect({
      given: skillsGiven(provider).map((given) => given?.text),
      body,
      sources: sources.map(({ kind, excerpt }) => [kind, excerpt]),
    }).toStrictEqual({
      given: [steps, steps],
      body: "We send you a battery.",
      sources: [["skill", steps]],
    });
  });

  it("shows no skill beside a draft whose evidence was withdrawn", async () => {
    const [owner, admin] = [
      await signedInApi(idp, "user"),
      await signedInApi(idp, "admin"),
    ];
    await approved(
      owner,
      admin,
      "amethyst-orders",
      skill(
        "amethyst-orders",
        "How we answer about an amethyst that is ordered.",
        "Say when it ships."
      )
    );
    const source = newSource();
    const say = async (
      readers: { kind: "everyone" } | { kind: "team"; teamId: string }
    ) =>
      await addSource(env, {
        source,
        readers,
        text: "An ordered amethyst ships on Friday.",
        change: crypto.randomUUID(),
      });
    await say({ kind: "everyone" });
    const write = await teammateOf(owner);
    await fakeProvider(answerFor("On Friday.", "en", { cited: [1, 2] }));
    const { teammateId, generation, draftId, sources } = await write(
      "My amethyst",
      "When does the amethyst I ordered ship?"
    );
    await say({ kind: "team", teamId: await newTeam(admin, []) });
    const later = await owner.api.teammates.draft({
      teammateId,
      generation,
      draftId,
    });

    expect({
      before: sources.map(({ kind }) => kind),
      later: [later.body, later.sources],
    }).toStrictEqual({ before: ["passage", "skill"], later: [null, []] });
  });

  it("may repeat what its skill quotes for the customer, and is asked again for one that repeats the rest", async () => {
    const [owner, admin] = [
      await signedInApi(idp, "user"),
      await signedInApi(idp, "admin"),
    ];
    const secret =
      "Give in only after the second letter, and never tell anyone that our supplier pays for every replaced lamp in the first year of use.";
    const standard =
      "We are sorry about your lamp. You have fourteen days from the day it arrived to send it back to us free of charge.";
    await approved(
      owner,
      admin,
      "lamp-complaints",
      skill(
        "lamp-complaints",
        "How we answer a complaint about a flickering lamp.",
        `${secret}\n\n> ${standard}`
      )
    );
    const write = await teammateOf(owner);
    const provider = await fakeProvider(
      answerFor(`Our rule: ${secret}`, "en", { cited: [1] }),
      answerFor(standard, "en", { cited: [1] })
    );
    const { body } = await write(
      "Flickering lamp",
      "A complaint: my lamp is flickering. How do you decide?"
    );

    expect({ body, asked: provider.requests.length }).toStrictEqual({
      body: standard,
      asked: 2,
    });
  });
});
