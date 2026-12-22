import { arr, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { Properties } from "@earendil-works/pi-schema";
import { heldNothing, heldOn } from "@grasp-os/brain/skill-needs";
import type { HeldCapabilities } from "@grasp-os/brain/skill-needs";
import { log } from "@grasp-os/shared/log";

import { defineCapability } from "./agent-capabilities.ts";
import type { CapabilityCall } from "./agent-capabilities.ts";
import { reachableTools } from "./agent-connections.ts";
import {
  auditedCall,
  chatAuthority,
  recordRunReads,
  requireOpenRun,
  RunApi,
} from "./agent-scope.ts";
import type { AgentApi, AgentScope } from "./agent-scope.ts";
import { forSandbox } from "./bindings.ts";
import {
  readSkillFor,
  selectSkillsFor,
  skillsReachOf,
} from "./brain/skill-selection.ts";
import type {
  HeldNow,
  SkillAt,
  SkillCard,
  SkillsReach,
  SkillVersion,
} from "./brain/skill-selection.ts";
import { audienceCut, skillReads } from "./history-access.ts";
import { markPrivateRead } from "./private-reads.ts";

// Skills for a chat's model and code (GRA-1826, GRA-1754, GRA-1844):
// both select and read from the Brain (brain/skill-selection.ts) as the agent for its
// person. Skills are guidance, so every chat gets this API, a shared one
// too, with no grant; and none grants one: what the code does after
// reading a skill is checked against the agent's own grants. How far it
// reads (`SkillsReach`): the person's own skills only in their own chat,
// where the answer reaches them alone; their teams' in their own
// conversation, but not while it works on an App's or a workflow's draft
// (`AgentScope.companyBrain`), where team skills would block writes.
// A shared chat's API reads Grasp's and, only while the
// whole audience is known to be members, the company's. A skill that
// needs a connection or tool the agent doesn't hold now (`heldBy`) is
// never listed, selected or read. Agents
// only read: writing, sharing and approving a skill are a person's, on
// their own session (skill-shares.ts). Each call is audited and shown in
// the chat, by count or version, never a skill's text.

/** One account at a time, after tool choices and class restrictions.
 * Only active usable connections qualify a skill (`usableConnections`,
 * respecting `ownChat` and shared audiences); a tool still to ask for
 * never qualifies one. */
export const heldBy = ({
  tools,
  usable,
}: Awaited<ReturnType<typeof reachableTools>>): HeldCapabilities => {
  const active = new Map(
    usable.flatMap(({ offered }) =>
      offered.status === "active" ? [[offered.id, offered] as const] : []
    )
  );
  return heldOn(
    [...active.values()],
    tools.filter((tool) => !tool.ask)
  );
};

/**
 * What a chat at `reach` holds: nothing where others share it (it has no
 * connections), else what its agent holds now (`heldBy`), asked when needed.
 */
export const heldIn =
  (env: Env, scope: Omit<AgentScope, "runId">, reach: SkillsReach): HeldNow =>
  async () => {
    if (reach === "company") {
      return heldNothing;
    }
    try {
      return heldBy(await reachableTools(env, scope));
    } catch (error) {
      log.warn("skills.held_unavailable", {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return heldNothing;
    }
  };

/** A skills API's scope: the chat's, and how far its skills go. */
type SkillsScope = AgentScope & { reach: SkillsReach };

/** Skills, as a chat's code reads them. */
export class SkillsApi extends RunApi<SkillsScope> {
  /** The skills that apply to a task, best first, each at its version. */
  async select(input: unknown): Promise<{ skills: SkillCard[] }> {
    return await this.#call(
      "skills.select",
      async (authority, reach) => {
        const skills = await selectSkillsFor(
          this.env,
          authority,
          reach,
          this.#held,
          input
        );
        await this.#keep(skills);
        return { skills };
      },
      ({ skills }) => ({ skills: skills.length })
    );
  }

  /** A skill at exactly the version listed or selected, whole. */
  async read(input: unknown): Promise<SkillVersion> {
    return await this.#call(
      "skills.read",
      async (authority, reach) => {
        const skill = await readSkillFor(
          this.env,
          authority,
          reach,
          this.#held,
          input
        );
        await this.#keep([skill]);
        return skill;
      },
      ({ version }) => ({ version })
    );
  }

  /**
   * Code can copy a description or team name as easily as the whole skill.
   * Pin each custom version for replay. Only a team or personal skill
   * needs confirmation before even the next call in this script writes.
   */
  async #keep(skills: readonly SkillAt[]): Promise<void> {
    const reads = skills.flatMap(skillReads);
    if (reads.length > 0) {
      await recordRunReads(this.env, this.scope, reads);
    }
    if (skills.some(({ scope }) => scope === "team" || scope === "person")) {
      await markPrivateRead(this.env, this.scope, "recall");
    }
  }

  /** What the chat's agent holds, asked only when a skill needs anything. */
  get #held(): HeldNow {
    return heldIn(this.env, this.scope, this.scope.reach);
  }

  /** One call, as the chat's agent, audited however it ends. */
  async #call<T>(
    method: string,
    run: (
      authority: ReturnType<typeof chatAuthority>,
      reach: SkillsReach
    ) => Promise<T>,
    detailOf: (result: T) => Record<string, number>
  ): Promise<T> {
    const { scope } = this;
    try {
      await requireOpenRun(this.env, scope, method);
      return await auditedCall(
        this.env,
        scope,
        { method, detailOf },
        async () => {
          // A guest can join between turns or while a script is running.
          const outsiders =
            scope.shared === true &&
            (await audienceCut(this.env, scope)) !== undefined;
          return await run(
            chatAuthority(scope),
            outsiders ? "grasp" : scope.reach
          );
        }
      );
    } catch (error) {
      throw forSandbox(error);
    }
  }
}

/** What each scope means, as the model reads it. */
const scopesDoc = (personal: boolean): string =>
  personal
    ? "`grasp`: Grasp's own; `company`: the company's; `team`: one of your person's teams' (`team` is its ID); `person`: your person's own, for their chats alone."
    : "`grasp`: Grasp's own; `company`: the company's.";

/** A skill's scope, as a chat at `personal` reaches them. */
const scopeOf = (personal: boolean) =>
  personal
    ? oneOf(["grasp", "company", "team", "person"], {
        description: scopesDoc(true),
      })
    : oneOf(["grasp", "company"], { description: scopesDoc(false) });

/** A team's skill names its team: only where a chat reaches teams' skills. */
const teamOf = (personal: boolean): Properties =>
  personal
    ? {
        team: opt(
          str({
            description:
              "A team's skill only: the team's ID, which a read names.",
          })
        ),
      }
    : {};

/** A team's skill names its team's name too, where a chat reaches teams' skills. */
const teamNameOf = (personal: boolean): Properties =>
  personal
    ? {
        teamName: opt(
          str({ description: "A team's skill only: the team's name." })
        ),
      }
    : {};

/** The skills capabilities of a chat at `personal`, its skills' reach as `reach` says. */
const skillsCapabilities = (personal: boolean) => {
  const scope = scopeOf(personal);
  const team = teamOf(personal);
  const serve = (call: CapabilityCall): SkillsApi =>
    new SkillsApi(call.env, {
      ...call.scope,
      reach: skillsReachOf(call.scope, !personal),
    });
  return [
    defineCapability({
      name: "skillsSelect",
      reads: true,
      callers: ["model", "code"],
      executionMode: "parallel",
      description:
        "Find skills by task, meaning or tool name, best matches first. If none applies, go without. A skill is how something is done here, at one version: keep it for the whole task, and read that version.",
      parameters: obj({ task: str({ minLength: 1 }) }),
      returns: obj({
        skills: arr(
          obj({
            scope,
            ...team,
            ...teamNameOf(personal),
            name: str(),
            version: int(),
            description: str({ description: "When to use it." }),
          })
        ),
      }),
      run: async (call, input) => await serve(call).select(input),
    }),
    defineCapability({
      name: "skillsRead",
      reads: true,
      callers: ["model", "code"],
      executionMode: "parallel",
      description:
        "A skill at exactly the version listed or selected: its whole SKILL.md.",
      parameters: obj({
        skill: obj(
          { scope, ...team, name: str(), version: int() },
          {
            open: true,
            description:
              "The matching card returned by skillsSelect, or the version the person explicitly requested.",
          }
        ),
      }),
      returns: obj({
        scope,
        ...team,
        name: str(),
        version: int(),
        text: str(),
      }),
      run: async (call, input) => await serve(call).read(input),
    }),
  ];
};

/**
 * `tools.skills*` in a person's own chat: their teams' skills too, and their
 * own in a turn they asked for there (`skillsReachOf`).
 */
export const skillsApi: AgentApi = {
  name: "skills",
  summary:
    "Find guidance for a task, including team and personal skills. A skill grants no access.",
  instructions:
    "How things are done here: Grasp's skills, the company's, your person's teams' and your person's own. A skill is guidance for a task; it grants no access.",
  capabilities: skillsCapabilities(true),
};

/** `tools.skills*` in a chat others share: Grasp's and the company's alone. */
export const sharedSkillsApi: AgentApi = {
  name: "skills",
  summary:
    "How things are done here: find the skills for a task and read one before you start. Guidance only: a skill grants no access.",
  instructions:
    "How things are done here: Grasp's skills and the company's. A skill is guidance for a task; it grants no access.",
  capabilities: skillsCapabilities(false),
};
