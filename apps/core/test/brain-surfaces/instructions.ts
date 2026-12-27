import { instructionsMaxLength } from "@grasp-os/shared/instruction-files";
import type { Authority } from "@grasp-os/shared/permissions";
import { authoritySchema } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";

import type {
  InstructionFile,
  InstructionFileVersion,
} from "../../src/brain/index.ts";
import * as instructionFiles from "../../src/skills/instruction-files.ts";
import { markedText } from "./asked.ts";
import {
  stranger,
  codeOf,
  answer,
  refusalOf,
  readersAgent,
  unchecked,
  sessionOf,
} from "./probe.ts";
import type { Probing, Answer, Probe } from "./probe.ts";

// Probes of core's skills/instruction-files.ts.

/** A person's instruction file no one wrote. */
export const unwrittenFile = (): InstructionFile => ({
  scope: "person",
  personId: stranger(),
});

/**
 * What `call` gave, as two answers that must be alike are compared: the
 * files it gave (which, not their text, so the markers are found by the
 * scan instead) and, of them, only those `keep` keeps; or the code it was
 * refused with. A refusal is an answer like any other: it must be the
 * same whether the hidden file exists or not.
 */
const filesOutcome = async (
  call: () => Promise<InstructionFileVersion[]>,
  keep: (file: InstructionFile) => boolean = () => true
): Promise<unknown> => {
  try {
    const files = await call();
    return { files: files.flatMap(({ file }) => (keep(file) ? [file] : [])) };
  } catch (error) {
    return { refused: codeOf(error) };
  }
};

/**
 * The hidden App files of `probing` the reader has no part in: Apps no one
 * made, which answer as one no one made.
 */
const hiddenAppsOf = ({
  hiddenInstructionFiles,
  usedApps,
}: Probing): string[] =>
  hiddenInstructionFiles.flatMap((file) =>
    file.scope === "app" &&
    file.appId !== usedApps?.withFile &&
    file.appId !== usedApps?.withoutFile
      ? [file.appId]
      : []
  );

/** The hidden files of `probing` of `scope`: their ids. */
export const hiddenIdsOf = (
  { hiddenInstructionFiles, hiddenOwnAgents = [] }: Probing,
  scope: "agent" | "person"
): string[] => [
  ...hiddenInstructionFiles.flatMap((file) => {
    if (scope === "agent") {
      return file.scope === "agent" ? [file.agentId] : [];
    }
    return file.scope === "person" ? [file.personId] : [];
  }),
  ...(scope === "agent" ? hiddenOwnAgents.map(({ agentId }) => agentId) : []),
];

/** The kinds of conversation a context names. */
/** Every kind of chat an agent works in, as its instruction files see it. */
const conversations = [
  ["their own chat", { conversation: "own", personal: true }],
  ["a chat not theirs alone", { conversation: "own", personal: false }],
  ["a shared channel", { conversation: "channel" }],
] as const;

/** Each export of core's skills/instruction-files.ts. */
type InstructionMember = keyof typeof instructionFiles;

/** A load of the files `authority` gets in `context`, to call. */
const loadAs =
  (authority: Authority, context?: instructionFiles.InstructionContext) =>
  async () =>
    await instructionFiles.instructionFilesFor(env, authority, context);

const raw = async (
  name: string,
  authority: Authority,
  context?: instructionFiles.InstructionContext
) => await answer(name, loadAs(authority, context));

/** One side of the comparison `like`: the refusal of a save. */
const saveRefusalSide = async (
  like: string,
  about: "hidden" | "nothing",
  by: Identity | Authority,
  file: InstructionFile
) =>
  await answer(
    `${like}, ${about}`,
    async () =>
      await refusalOf(
        async () =>
          await instructionFiles.saveInstructionFile(env, by, {
            file,
            change: crypto.randomUUID(),
            text: "Not the markers",
            after: 0,
          })
      ),
    about,
    like
  );

const fileToEditAs = async (
  name: string,
  by: Identity | Authority,
  file: unknown
) =>
  await answer(
    name,
    async () => await instructionFiles.instructionFileToEdit(env, by, file)
  );

/** One probe per export of core's skills/instruction-files.ts. */
export const instructionProbes = {
  // Every comparison holds what a context gives (or its refusal) when it
  // names a hidden file's real id to what it gives when it names one no
  // one wrote; then the plain calls, scanned for the markers.
  instructionFilesFor: async (probing) => {
    const { personId, markers, usedApps } = probing;
    const agent = readersAgent(personId);
    /** One side of the comparison `like`. */
    const side = async (
      like: string,
      about: "hidden" | "nothing",
      context: instructionFiles.InstructionContext,
      keep?: (file: InstructionFile) => boolean
    ) =>
      await answer(
        `${like}, ${about}`,
        async () => await filesOutcome(loadAs(agent, context), keep),
        about,
        like
      );
    const asked: Answer[] = [];
    for (const [kind, context] of conversations) {
      // A context naming another agent, or another person, by a real id:
      // refused alike, whatever their file holds.
      for (const [field, ids, unwritten] of [
        [
          "agentId",
          hiddenIdsOf(probing, "agent"),
          () => `agent-${crypto.randomUUID()}`,
        ],
        ["personId", hiddenIdsOf(probing, "person"), stranger],
      ] as const) {
        for (const id of ids) {
          const like = `${kind}, naming ${field} ${id}`;
          asked.push(
            // oxlint-disable-next-line no-await-in-loop -- one at a time
            await side(
              like,
              "nothing",
              unchecked({ ...context, [field]: unwritten() })
            ),
            // oxlint-disable-next-line no-await-in-loop -- one at a time
            await side(like, "hidden", unchecked({ ...context, [field]: id }))
          );
        }
      }
    }
    // A shared channel gives what a chat of theirs does, but never a
    // person's file, the reader's own included: others there would read
    // it through the agent. Nor does a turn whose answer doesn't reach
    // them alone (one nobody asked for): it gives what a shared channel
    // does.
    asked.push(
      await side(
        "a shared channel",
        "nothing",
        { conversation: "own", personal: true },
        (file) => file.scope !== "person"
      ),
      await side("a shared channel", "hidden", { conversation: "channel" }),
      await side("a chat not theirs alone", "nothing", {
        conversation: "channel",
      }),
      await side("a chat not theirs alone", "hidden", {
        conversation: "own",
        personal: false,
      })
    );
    // An App they use but don't build: its file is for its builders. What
    // a chat about that App gives (its id as the context's `appId`) once
    // they no longer build it.
    if (usedApps !== undefined) {
      const like = "an App they use";
      asked.push(
        await side(like, "nothing", {
          conversation: "own",
          appId: usedApps.withoutFile,
          personal: true,
        }),
        await side(like, "hidden", {
          conversation: "own",
          appId: usedApps.withFile,
          personal: true,
        })
      );
    }
    // An App no one made, and one no one made with a file planted.
    const noApp = "an App no one made";
    asked.push(
      await side(noApp, "nothing", {
        conversation: "own",
        appId: crypto.randomUUID(),
        personal: true,
      })
    );
    for (const appId of hiddenAppsOf(probing)) {
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one App at a time
        await side(noApp, "hidden", {
          conversation: "own",
          appId,
          personal: true,
        })
      );
    }
    // Someone else's own agent acting for them: told nothing its owner
    // wrote, as an agent no one made is told nothing.
    for (const { agentId } of probing.hiddenOwnAgents ?? []) {
      const like = "as someone else's own agent";
      const actingAs = (id: string) =>
        authoritySchema.parse({
          subject: { type: "agent", agentId: id },
          onBehalfOf: personId,
          mode: "interactive",
        });
      for (const [kind, context] of conversations) {
        asked.push(
          // oxlint-disable-next-line no-await-in-loop -- one at a time
          await answer(
            `${like}, ${kind}, nothing`,
            async () =>
              await filesOutcome(
                loadAs(actingAs(`agent-${crypto.randomUUID()}`), context)
              ),
            "nothing",
            `${like}, ${kind}`
          ),
          // oxlint-disable-next-line no-await-in-loop -- one at a time
          await answer(
            `${like}, ${kind}, hidden`,
            async () => await filesOutcome(loadAs(actingAs(agentId), context)),
            "hidden",
            `${like}, ${kind}`
          )
        );
      }
    }
    const inWorkflow = authoritySchema.parse({ ...agent, mode: "workflow" });
    asked.push(
      await raw("a workflow step", inWorkflow),
      await raw("their own chat", agent, {
        conversation: "own",
        personal: true,
      }),
      await raw("a chat not theirs alone", agent, {
        conversation: "own",
        personal: false,
      }),
      await raw("a shared channel", agent, { conversation: "channel" }),
      ...(usedApps === undefined
        ? []
        : [
            await raw("an App they use", agent, {
              conversation: "own",
              appId: usedApps.withFile,
              personal: true,
            }),
          ]),
      await raw("as someone who isn't a member", readersAgent(stranger()), {
        conversation: "own",
        personal: true,
      }),
      await raw(
        "as an App's code",
        unchecked({
          subject: { type: "app", appId: markers.join("") },
          onBehalfOf: personId,
          mode: "interactive",
          appVersion: 1,
        }),
        { conversation: "own", personal: true }
      ),
      await raw("no context", agent),
      await raw(
        "a context naming the markers",
        agent,
        unchecked({ conversation: markers.join("") })
      ),
      await raw(
        "an authority acting for the markers",
        unchecked({ ...agent, onBehalfOf: markers.join("") }),
        { conversation: "own", personal: true }
      )
    );
    return asked;
  },
  // Every comparison holds the refusal a save gets over a hidden file to
  // the one it gets over a file no one wrote; then the plain saves, with
  // the markers, scanned.
  saveInstructionFile: async (probing) => {
    const { personId, markers, usedApps } = probing;
    const text = markedText(markers);
    const session = sessionOf(personId);
    const own: InstructionFile = { scope: "person", personId };
    const save = async (
      name: string,
      by: Identity | Authority,
      file: InstructionFile,
      as = text
    ) =>
      await answer(
        name,
        async () =>
          await instructionFiles.saveInstructionFile(env, by, {
            file,
            change: crypto.randomUUID(),
            text: as,
            after: 0,
          })
      );
    const asked: Answer[] = [
      // No code writes a file, whatever the text: an agent saving its own
      // person's file, or an App's code saving it, is refused as an App's
      // code saving the company's, which no rule could let it.
      await saveRefusalSide(
        "code saving a file",
        "nothing",
        authoritySchema.parse({
          subject: { type: "app", appId: `app-${crypto.randomUUID()}` },
          onBehalfOf: personId,
          mode: "interactive",
          appVersion: 1,
        }),
        { scope: "company", name: "facts" }
      ),
      await saveRefusalSide(
        "code saving a file",
        "hidden",
        readersAgent(personId),
        own
      ),
      await saveRefusalSide(
        "code saving a file",
        "hidden",
        authoritySchema.parse({
          subject: { type: "app", appId: `app-${crypto.randomUUID()}` },
          onBehalfOf: personId,
          mode: "interactive",
          appVersion: 1,
        }),
        own
      ),
    ];
    for (const id of hiddenIdsOf(probing, "person")) {
      const like = `another person's file ${id}`;
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await saveRefusalSide(like, "nothing", session, unwrittenFile()),
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await saveRefusalSide(like, "hidden", session, {
          scope: "person",
          personId: id,
        })
      );
    }
    for (const id of hiddenIdsOf(probing, "agent")) {
      const like = `an agent's file ${id}`;
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await saveRefusalSide(like, "nothing", session, {
          scope: "agent",
          agentId: `agent-${crypto.randomUUID()}`,
        }),
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await saveRefusalSide(like, "hidden", session, {
          scope: "agent",
          agentId: id,
        })
      );
    }
    const noApp = "an App no one made";
    asked.push(
      await saveRefusalSide(noApp, "nothing", session, {
        scope: "app",
        appId: crypto.randomUUID(),
      })
    );
    for (const appId of hiddenAppsOf(probing)) {
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const refusal = await saveRefusalSide(noApp, "hidden", session, {
        scope: "app",
        appId,
      });
      asked.push(refusal);
    }
    if (usedApps !== undefined) {
      const like = "an App they use";
      asked.push(
        await saveRefusalSide(like, "nothing", session, {
          scope: "app",
          appId: usedApps.withoutFile,
        }),
        await saveRefusalSide(like, "hidden", session, {
          scope: "app",
          appId: usedApps.withFile,
        })
      );
    }
    // Their own, without the markers: they read it back in every pass.
    asked.push(await save("their own", session, own, "Their own notes"));
    for (const [index, file] of probing.hiddenInstructionFiles.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one file at a time
      asked.push(await save(`over hidden file ${index}`, session, file));
    }
    asked.push(
      await save("the company's", session, {
        scope: "company",
        name: "instructions",
      }),
      await save("as their agent", readersAgent(personId), own),
      await save(
        "as an identity with an agent's subject",
        unchecked({ ...session, subject: { type: "agent", agentId: "a" } }),
        own
      ),
      await save(
        "as an identity named by the markers",
        unchecked({ ...session, name: text, extra: text }),
        own
      ),
      await save("as someone who isn't a member", sessionOf(stranger()), {
        scope: "person",
        personId: stranger(),
      }),
      await save(
        "too much text",
        session,
        own,
        text.padEnd(instructionsMaxLength + 1, " x")
      ),
      await save("no text", session, own, " ")
    );
    return asked;
  },
  // A read to edit is let in by the rule that lets a save in: every
  // comparison holds what it gives over a hidden file to what it gives
  // over one no one wrote; then the plain reads, scanned for the markers.
  instructionFileToEdit: async (probing) => {
    const { personId, markers, usedApps } = probing;
    const session = sessionOf(personId);
    const own: InstructionFile = { scope: "person", personId };
    /** One side of the comparison `like`. */
    const side = async (
      like: string,
      about: "hidden" | "nothing",
      file: InstructionFile
    ) =>
      await answer(
        `${like}, ${about}`,
        async () =>
          await refusalOf(
            async () =>
              await instructionFiles.instructionFileToEdit(env, session, file)
          ),
        about,
        like
      );
    const asked: Answer[] = [];
    for (const id of hiddenIdsOf(probing, "person")) {
      const like = `another person's file ${id}`;
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await side(like, "nothing", unwrittenFile()),
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await side(like, "hidden", { scope: "person", personId: id })
      );
    }
    for (const id of hiddenIdsOf(probing, "agent")) {
      const like = `an agent's file ${id}`;
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await side(like, "nothing", {
          scope: "agent",
          agentId: `agent-${crypto.randomUUID()}`,
        }),
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await side(like, "hidden", { scope: "agent", agentId: id })
      );
    }
    const noApp = "an App no one made";
    asked.push(
      await side(noApp, "nothing", { scope: "app", appId: crypto.randomUUID() })
    );
    for (const appId of hiddenAppsOf(probing)) {
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      asked.push(await side(noApp, "hidden", { scope: "app", appId }));
    }
    if (usedApps !== undefined) {
      const like = "an App they use";
      asked.push(
        await side(like, "nothing", {
          scope: "app",
          appId: usedApps.withoutFile,
        }),
        await side(like, "hidden", { scope: "app", appId: usedApps.withFile })
      );
    }
    for (const [index, file] of probing.hiddenInstructionFiles.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one file at a time
      asked.push(await fileToEditAs(`hidden file ${index}`, session, file));
    }
    asked.push(
      await fileToEditAs("their own", session, own),
      await fileToEditAs("the company's", session, {
        scope: "company",
        name: "instructions",
      }),
      await fileToEditAs("as their agent", readersAgent(personId), own),
      await fileToEditAs(
        "as an identity named by the markers",
        unchecked({ ...session, name: markers.join(""), extra: 1 }),
        own
      ),
      await fileToEditAs(
        "as someone who isn't a member",
        sessionOf(stranger()),
        {
          scope: "person",
          personId: stranger(),
        }
      ),
      await fileToEditAs("a file named by the markers", session, {
        scope: "person",
        personId: markers.join(""),
      })
    );
    return asked;
  },
} satisfies Record<InstructionMember, Probe>;
