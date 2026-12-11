import { describe, expect, it } from "vite-plus/test";

import {
  defaultFlow,
  flowAgreementsOf,
  flowOpening,
  flowPresets,
  flowScreens,
  flowInterviews,
  flowProblemOf,
  flowSteps,
  flowWaitsForGo,
  onboardingBehind,
  onboardingFlowSchema,
  setupSteps,
  startingFlowOf,
  storedFlowOf,
} from "../src/onboarding-flow.ts";
import type { FlowStep, OnboardingFlow } from "../src/onboarding-flow.ts";
import { knownPercent, knownSourcesOf } from "../src/onboarding-gate.ts";

/** The default flow's steps in `order`, with those in `off` switched off. */
const stepsOf = (
  order: readonly FlowStep[] = flowSteps,
  off: readonly FlowStep[] = []
) => order.map((id) => ({ id, on: !off.includes(id) }));

/** The default flow's steps with `one` moved to just before `other`. */
const moved = (one: FlowStep, other: FlowStep): FlowStep[] => {
  const rest = flowSteps.filter((step) => step !== one);
  const at = rest.indexOf(other);
  return [...rest.slice(0, at), one, ...rest.slice(at)];
};

/** A source that counts for ten, with `known` of it in. */
const weighed = (known: number) => ({ weight: 10, known });

/** A flow's steps by name, in its order. */
const order = (flow: OnboardingFlow) => flow.steps.map(({ id }) => id);

describe("an onboarding flow", () => {
  it("is everything, in order, for a company whose flow nobody set", () => {
    expect({
      valid: onboardingFlowSchema.safeParse(defaultFlow).success,
      steps: defaultFlow.steps.filter(({ on }) => on).map(({ id }) => id),
      interviews: flowInterviews(defaultFlow),
      agreements: flowAgreementsOf(defaultFlow),
    }).toStrictEqual({
      valid: true,
      steps: [...flowSteps],
      interviews: true,
      agreements: ["processing", "assessment", "council"],
    });
  });

  it("takes its steps in any order and any of them off, as long as who's who comes before what needs the staff list", () => {
    expect({
      reordered: flowProblemOf(stepsOf(moved("documents", "welcome"))),
      onlyAi: flowProblemOf(
        stepsOf(
          flowSteps,
          flowSteps.filter((step) => step !== "ai")
        )
      ),
      // Who's who off is fine once nothing needs the staff list.
      noStaffList: flowProblemOf(
        stepsOf(flowSteps, ["company", "leads", "interviews"])
      ),
      leadsFirst: flowProblemOf(stepsOf(moved("leads", "company"))),
      interviewsFirst: flowProblemOf(stepsOf(moved("interviews", "company"))),
      leadsWithout: flowProblemOf(stepsOf(flowSteps, ["company"])),
      // Off, a step can stand anywhere.
      leadsFirstButOff: flowProblemOf(
        stepsOf(moved("leads", "company"), ["leads"])
      ),
    }).toStrictEqual({
      reordered: null,
      onlyAi: null,
      noStaffList: null,
      leadsFirst: "staff_list",
      interviewsFirst: "staff_list",
      leadsWithout: "staff_list",
      leadsFirstButOff: null,
    });
  });

  it("names every step once", () => {
    const [first, ...rest] = stepsOf();
    expect({
      missing: flowProblemOf(rest),
      twice: flowProblemOf(
        first === undefined ? rest : [first, first, ...rest.slice(1)]
      ),
      unknown: onboardingFlowSchema.safeParse({
        ...defaultFlow,
        steps: [{ id: "payroll", on: true }, ...rest],
      }).success,
      outOfOrder: onboardingFlowSchema.safeParse({
        ...defaultFlow,
        steps: stepsOf(moved("leads", "company")),
      }).success,
    }).toStrictEqual({
      missing: "steps",
      twice: "steps",
      unknown: false,
      outOfOrder: false,
    });
  });

  it("reads a kept flow back, and one that can't be read as all of it", () => {
    const short: OnboardingFlow = {
      ...defaultFlow,
      steps: stepsOf(flowSteps, ["documents"]),
    };
    expect({
      kept: storedFlowOf(JSON.stringify(short)),
      none: storedFlowOf(null),
      // Kept before a step was added: one short.
      stale: storedFlowOf(
        JSON.stringify({ ...short, steps: short.steps.slice(1) })
      ),
      broken: storedFlowOf("{"),
    }).toStrictEqual({
      kept: { flow: short, set: true },
      none: { flow: defaultFlow, set: false },
      stale: { flow: defaultFlow, set: false },
      broken: { flow: defaultFlow, set: false },
    });
  });

  it("interviews nobody and asks for no agreement where the onboarding is off", () => {
    const off: OnboardingFlow = { ...defaultFlow, on: false };
    const noInterviews: OnboardingFlow = {
      ...defaultFlow,
      steps: stepsOf(flowSteps, ["interviews"]),
      grasp: {
        kickoff: false,
        agreements: { processing: true, assessment: false, council: false },
      },
    };
    expect({
      off: [flowInterviews(off), flowAgreementsOf(off)],
      noInterviews: [
        flowInterviews(noInterviews),
        flowAgreementsOf(noInterviews),
      ],
    }).toStrictEqual({
      off: [false, []],
      noInterviews: [false, ["processing"]],
    });
  });

  it("asks for the sources its steps give, so what Grasp knows is a share of what is asked", () => {
    const short: OnboardingFlow = {
      ...defaultFlow,
      steps: stepsOf(flowSteps, ["documents", "interviews"]),
      grasp: { ...defaultFlow.grasp, kickoff: false },
    };
    expect({
      whole: knownSourcesOf(defaultFlow),
      short: knownSourcesOf(short),
      off: knownSourcesOf({ ...defaultFlow, on: false }),
      half: knownPercent([weighed(1), weighed(0)]),
      thirds: knownPercent([weighed(1), weighed(1), weighed(0)]),
      nothingAsked: knownPercent([]),
    }).toStrictEqual({
      whole: [
        "kickoff",
        "people",
        "sources",
        "documents",
        "leads",
        "conversations",
        "review",
      ],
      short: ["people", "sources", "leads"],
      off: [],
      half: 50,
      thirds: 67,
      nothingAsked: 100,
    });
  });

  it("starts from presets that all work, each opening once its admin finished the last screen, or at once with none", () => {
    expect(
      Object.entries(flowPresets).map(([name, flow]) => [
        name,
        onboardingFlowSchema.safeParse(flow).success,
        flowScreens(flow),
        flowOpening(flow),
      ])
    ).toStrictEqual([
      [
        "full",
        true,
        setupSteps.filter(
          (step) => !["listening", "review", "open"].includes(step)
        ),
        "finished",
      ],
      [
        "short",
        true,
        ["welcome", "ai", "company", "leads", "team"],
        "finished",
      ],
      [
        "setup",
        true,
        ["welcome", "ai", "company", "sources", "documents"],
        "finished",
      ],
      ["none", true, [], "at_once"],
    ]);
  });

  it("starts a company's onboarding with the flow its deployment names, and with all of it for anything else", () => {
    expect({
      short: startingFlowOf("short"),
      setup: startingFlowOf("setup"),
      none: startingFlowOf("none"),
      full: startingFlowOf("full"),
      unset: startingFlowOf(null),
      unknown: startingFlowOf("everything"),
      // A flow itself is never taken from the config, only a name.
      aFlow: startingFlowOf(flowPresets.none),
    }).toStrictEqual({
      short: flowPresets.short,
      setup: flowPresets.setup,
      none: flowPresets.none,
      full: null,
      unset: null,
      unknown: null,
      aFlow: null,
    });
  });

  it("puts the interviews' screen last, then the story of what comes next, wherever the flow has the steps", () => {
    const early = {
      ...defaultFlow,
      steps: stepsOf([
        "about",
        "welcome",
        "ai",
        "company",
        "interviews",
        "sources",
        "documents",
        "leads",
      ]),
    };
    expect({
      step: order(early)[4],
      screens: flowScreens(early).slice(-3),
    }).toStrictEqual({
      step: "interviews",
      screens: ["leads", "team", "about"],
    });
  });

  it("never shows the screens that are no longer shown, in any flow", () => {
    const flows = [
      defaultFlow,
      ...Object.values(flowPresets),
      { ...defaultFlow, steps: stepsOf(moved("interviews", "welcome")) },
    ];
    expect(
      flows
        .flatMap(flowScreens)
        .filter((screen) => ["listening", "review", "open"].includes(screen))
    ).toStrictEqual([]);
  });

  it("has the onboarding behind everyone once the gate is open, and while it is closed only an admin who finished every screen, interviews or not", () => {
    const screens = flowScreens(defaultFlow);
    const closed = { flow: defaultFlow, open: false };
    expect({
      interviews: flowInterviews(defaultFlow),
      opening: flowOpening(defaultFlow),
      adminHalfWay: onboardingBehind({
        ...closed,
        done: screens.slice(0, -1),
        admin: true,
      }),
      adminFinished: onboardingBehind({
        ...closed,
        done: screens,
        admin: true,
      }),
      // The gate closed: a member waits, however far the admins are.
      memberFinished: onboardingBehind({ ...closed, done: screens }),
      // A place kept from before still reads, the screens no longer shown in it.
      keptFromBefore: onboardingBehind({
        ...closed,
        done: setupSteps,
        admin: true,
      }),
      memberOpen: onboardingBehind({ flow: defaultFlow, done: [], open: true }),
      noScreens: onboardingBehind({
        flow: flowPresets.none,
        done: [],
        open: false,
      }),
    }).toStrictEqual({
      interviews: true,
      opening: "finished",
      adminHalfWay: false,
      adminFinished: true,
      memberFinished: false,
      keptFromBefore: true,
      memberOpen: true,
      noScreens: true,
    });
  });

  it("where it opens only on Grasp's go, has the onboarding behind nobody but Grasp's staff while the gate is closed, not even an admin who finished, and everyone once it is open", () => {
    const onGo: OnboardingFlow = { ...defaultFlow, opens: "go" };
    const screens = flowScreens(onGo);
    const closed = { flow: onGo, open: false };
    expect({
      opening: flowOpening(onGo),
      adminHalfWay: onboardingBehind({
        ...closed,
        done: screens.slice(0, -1),
        admin: true,
      }),
      adminFinished: onboardingBehind({
        ...closed,
        done: screens,
        admin: true,
      }),
      memberFinished: onboardingBehind({ ...closed, done: screens }),
      staffHalfWay: onboardingBehind({
        ...closed,
        done: screens.slice(0, -1),
        admin: true,
        staff: true,
      }),
      staffFinished: onboardingBehind({
        ...closed,
        done: screens,
        admin: true,
        staff: true,
      }),
      open: onboardingBehind({ flow: onGo, done: screens, open: true }),
      // Nothing to go through: it opens at once, however staff set it.
      noScreens: flowOpening({ ...flowPresets.none, opens: "go" }),
    }).toStrictEqual({
      opening: "go",
      adminHalfWay: false,
      adminFinished: false,
      memberFinished: false,
      staffHalfWay: false,
      staffFinished: true,
      open: true,
      noScreens: "at_once",
    });
  });

  it("waits for Grasp's go once every screen of a flow that opens on it is finished, and never on one that opens as the admin finishes", () => {
    const onGo: OnboardingFlow = { ...defaultFlow, opens: "go" };
    const screens = flowScreens(onGo);
    expect({
      halfWay: flowWaitsForGo(onGo, screens.slice(0, -1)),
      finished: flowWaitsForGo(onGo, screens),
      // A screen staff switch on later is one more to finish.
      screenAdded: flowWaitsForGo(
        { ...onGo, steps: stepsOf(flowSteps) },
        screens.filter((screen) => screen !== "documents")
      ),
      asTheyFinish: flowWaitsForGo(defaultFlow, screens),
      noOnboarding: flowWaitsForGo({ ...flowPresets.none, opens: "go" }, []),
    }).toStrictEqual({
      halfWay: false,
      finished: true,
      screenAdded: false,
      asTheyFinish: false,
      noOnboarding: false,
    });
  });

  it("opens at once with every step off", () => {
    expect(
      flowOpening({ ...defaultFlow, steps: stepsOf(flowSteps, flowSteps) })
    ).toBe("at_once");
  });
});
