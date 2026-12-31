// @vitest-environment happy-dom

import type { Gap } from "@grasp-os/shared/brain";
import type { ChatAsked } from "@grasp-os/shared/chat-asks";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
import { messageScrollerVars } from "@grasp-os/ui/components/message-scroller.stylex";
import { colors, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import * as stylex from "@stylexjs/stylex";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { ChatSkillSuggestion } from "../brain/brain-suggestion.tsx";
import { panelFoot } from "../frame/panels/open-margin.stylex.ts";
import { waitingFor } from "../home/waiting-feed.tsx";
import { withSessionOn } from "../testing/test-core.ts";
import { BrainQuestions } from "./approvals/brain-questions.tsx";
import { BuildsFailure } from "./builds.tsx";
import { Foot } from "./chat-body.tsx";
import { AskOrCompose } from "./composer/asked-questions.tsx";
import { Composer } from "./composer/composer.tsx";
import { ModelsUnavailableNotice } from "./composer/models-unavailable.tsx";
import { OverLog, ownGround } from "./over-log.tsx";
import { SoulReady } from "./soul-ready.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

await import("./composer/asked-questions-card.tsx");

const nothing = () => {
  // No-op in test.
};

const PHONE = media.maxSm;
const HALF = `(${size.controlXs} / 2 + ${space["2"]})`;
const BEHIND = `(${space["4"]} + ${HALF})`;
const BEHIND_ON_PHONE = `(${space["2"]} + ${HALF})`;

// StyleX compiles every atomic property+value to one deterministic class name,
// so matching an element's classList against these verifies the emitted CSS.
const expected = stylex.create({
  pointerNone: { pointerEvents: "none" },
  pointerAuto: { pointerEvents: "auto" },
  displayContents: { display: "contents" },
  widthAuto: { width: "auto" },
  cardBg: { backgroundColor: colors.card },
  panelInset: {
    marginInline: { default: panelFoot.room, [PHONE]: space["3"] },
  },
  columnInset: {
    marginInline: { default: space["4"], [PHONE]: space["3"] },
  },
  clampedOver: (height: string) => ({
    [messageScrollerVars.foot]: {
      default: `max(0px, ${height} - ${BEHIND})`,
      [PHONE]: `max(0px, ${height} - ${BEHIND_ON_PHONE})`,
    },
  }),
  raisedBelow: (height: string, below: string) => ({
    marginBlockEnd: `calc(${below} + ${HALF})`,
    [messageScrollerVars.foot]: `max(0px, ${height} - ${below} - ${HALF})`,
  }),
});

const classesOf = (style: stylex.StyleXStyles): string[] =>
  (stylex.props(style).className ?? "").split(" ").filter(Boolean);

const hasStyle = (
  element: Element | null | undefined,
  style: stylex.StyleXStyles
): boolean =>
  element !== null &&
  element !== undefined &&
  classesOf(style).every((cls) => element.classList.contains(cls));

/** Resolves inherited `pointer-events` up the DOM tree from `element`. */
const effectivePointerEvents = (
  element: Element | null | undefined
): "auto" | "missing" | "none" => {
  if (element === null || element === undefined) {
    return "missing";
  }
  for (
    let node: Element | null = element;
    node !== null;
    node = node.parentElement
  ) {
    if (hasStyle(node, expected.pointerAuto)) {
      return "auto";
    }
    if (hasStyle(node, expected.pointerNone)) {
      return "none";
    }
  }
  return "auto";
};

const renderInRouter = async (
  ui: ReactElement,
  handlers: Record<string, unknown> = {}
) => {
  const core = { withSession: withSessionOn(handlers) };
  const rootRoute = createRootRoute({ component: Outlet });
  const shellRoute = createRoute({
    id: "_shell",
    getParentRoute: () => rootRoute,
    beforeLoad: () => ({
      identity: {
        userId: "user-1",
        email: "user@acme.test",
        name: "User",
        role: "admin" as const,
        teams: [],
        staff: false,
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
    }),
    component: Outlet,
  });
  const indexRoute = createRoute({
    getParentRoute: () => shellRoute,
    path: "/",
    component: () => ui,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([shellRoute.addChildren([indexRoute])]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  return host;
};

const asked: ChatAsked = {
  callId: "call-1",
  questions: [
    {
      kind: "choice",
      question: "Which team?",
      options: [{ label: "Finance" }, { label: "Ops" }],
    },
  ],
};

const gap: Gap = {
  id: "gap-1",
  question: "Who signs off on invoices?",
  owner: "Finance",
  sourceId: "src-1",
  about: [],
};

const soulId = teammateIdSchema.parse(
  "tm_0b5d2bd2-7b07-402d-8000-000000000001"
);

const readyFeed: WaitingFeed = {
  readAt: "2026-12-31T12:00:00.000Z",
  items: [
    {
      kind: "teammateDraft",
      id: "draft-1",
      at: "2026-12-31T12:00:00.000Z",
      urgent: false,
      waitsOn: { type: "person", userId: "user-1" },
      verdicts: [],
      draft: {
        draftId: "draft-1",
        teammateId: soulId,
        generation: 1,
        revision: 1,
        name: "Ada",
        hue: "amber",
        starter: "answers",
        shape: "orb",
        variant: null,
        ownerId: "user-1",
        ownerName: "User",
        requester: { userId: "customer-1", name: "Customer" },
        copied: null,
        subject: "Invoice follow-up",
        outside: true,
        delivery: undefined,
        approvedBy: undefined,
        state: "review",
        reviewerRole: "owner",
        contact: null,
        failure: null,
      },
    },
  ],
  itemStates: {},
  unread: [],
  unreadNotifications: 0,
};

const stubResizeObserver = () => {
  let notify: (() => void) | undefined;
  class FakeResizeObserver {
    readonly #observed = new Set<Element>();
    constructor(onResize: () => void) {
      notify = onResize;
    }
    observe(target: Element) {
      this.#observed.add(target);
    }
    disconnect() {
      this.#observed.clear();
    }
  }
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  return () => {
    notify?.();
  };
};

describe("OverLog and floating footer controls", () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("clamps negative foot overlap to zero while a short footer loads", async () => {
    const host = await renderInRouter(
      <OverLog foot={<div data-testid="short-foot" />}>
        <div data-testid="thread" />
      </OverLog>
    );
    const log = host.querySelector('[data-testid="thread"]')?.parentElement;
    expect({
      clampedClass: hasStyle(log, expected.clampedOver("0px")),
      inlineClampsZero: (log?.getAttribute("style") ?? "").includes(
        "max(0px, 0px -"
      ),
    }).toStrictEqual({
      clampedClass: true,
      inlineClampsZero: true,
    });
  });

  it("raises the thread's lower edge behind the box when a notice sits below it", async () => {
    const notify = stubResizeObserver();
    const host = await renderInRouter(
      <OverLog
        foot={
          <Foot>
            <Composer
              busy={false}
              model="openai/gpt-5"
              models={["openai/gpt-5"]}
              onRetry={nothing}
              onSend={nothing}
              onText={nothing}
              text=""
              unavailable="Models could not be read."
            />
          </Foot>
        }
      >
        <div data-testid="thread" />
      </OverLog>
    );

    const log = host.querySelector('[data-testid="thread"]')?.parentElement;
    const floats = log?.nextElementSibling;
    const card = host.querySelector('[data-slot="prompt-input"] fieldset');
    if (
      !(floats instanceof HTMLElement) ||
      !(card instanceof HTMLElement) ||
      !(log instanceof HTMLElement)
    ) {
      throw new TypeError("Missing OverLog elements");
    }

    Object.defineProperty(floats, "offsetHeight", {
      configurable: true,
      value: 100,
    });
    floats.getBoundingClientRect = () => new DOMRect(0, 500, 800, 100);
    // Box ends 56px above the footer's bottom (16px padding + 40px notice below it).
    card.getBoundingClientRect = () => new DOMRect(40, 500, 720, 44);

    await act(async () => {
      notify();
      await Promise.resolve();
    });

    const inline = log.getAttribute("style") ?? "";
    expect({
      raisedStyle: hasStyle(log, expected.raisedBelow("100px", "56px")),
      marginRaised: inline.includes("calc(56px +"),
      footClamped: inline.includes("max(0px, 100px - 56px -"),
    }).toStrictEqual({
      raisedStyle: true,
      marginRaised: true,
      footClamped: true,
    });
  });

  it("lets transparent floating footer areas pass pointer events through while keeping Foot + Composer, errors, and SoulReady interactive", async () => {
    vi.spyOn(waitingFor("admin"), "read").mockResolvedValue(readyFeed);
    const host = await renderInRouter(
      <OverLog
        foot={
          <Foot>
            <BuildsFailure
              read={{
                builds: undefined,
                failure: { state: "offline" },
                retrying: false,
                retry: nothing,
              }}
            />
            <SoulReady running={false} soulId={soulId} />
            <Composer
              busy={false}
              model="openai/gpt-5"
              models={["openai/gpt-5"]}
              onAttach={nothing}
              onSend={nothing}
              onText={nothing}
              text=""
            />
          </Foot>
        }
      >
        <div data-testid="thread" />
      </OverLog>
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const log = host.querySelector('[data-testid="thread"]')?.parentElement;
    const floats = log?.nextElementSibling;
    const footer = host.querySelector('[data-slot="chat-footer"]');
    const form = host.querySelector('[data-slot="prompt-input"]');

    expect({
      floats: effectivePointerEvents(floats),
      footer: effectivePointerEvents(footer),
      composerWrapperIsContents: hasStyle(
        form?.parentElement,
        expected.displayContents
      ),
      form: effectivePointerEvents(form),
      textbox: effectivePointerEvents(host.querySelector('[role="textbox"]')),
      mic: effectivePointerEvents(
        host.querySelector('button[aria-label="Dictate"]')
      ),
      add: effectivePointerEvents(
        host.querySelector('button[aria-label="Add"]')
      ),
      alert: effectivePointerEvents(host.querySelector('[data-slot="alert"]')),
      pill: effectivePointerEvents(host.querySelector("a")),
    }).toStrictEqual({
      floats: "none",
      footer: "none",
      composerWrapperIsContents: true,
      form: "auto",
      textbox: "auto",
      mic: "auto",
      add: "auto",
      alert: "auto",
      pill: "auto",
    });

    // Plain Composer without an AI provider keeps NoProviderBox and `before` interactive.
    const noProviderHost = await renderInRouter(
      <OverLog
        foot={
          <Foot>
            <Composer
              before={<button type="button">Back to questions</button>}
              busy={false}
              model=""
              models={[]}
              onSend={nothing}
              onText={nothing}
              text=""
            />
          </Foot>
        }
      >
        <div data-testid="thread" />
      </OverLog>
    );

    expect({
      noProviderBox: effectivePointerEvents(
        noProviderHost.querySelector('[data-slot="no-provider-box"]')
      ),
      backButton: effectivePointerEvents(
        noProviderHost.querySelector("button")
      ),
    }).toStrictEqual({
      noProviderBox: "auto",
      backButton: "auto",
    });
  });

  it("gives bare scope and models-unavailable rows a solid ground and pointer interaction over the thread", async () => {
    const host = await renderInRouter(
      <OverLog
        foot={
          <Foot>
            <AskOrCompose
              asking={asked}
              busy={false}
              failure="Could not send"
              model="openai/gpt-5"
              models={["openai/gpt-5"]}
              onAnswer={async () => await Promise.resolve(true)}
              onRetry={nothing}
              onSend={nothing}
              onText={nothing}
              subject={{
                scoped: true,
                icon: false,
                line: <span>About Invoices</span>,
                more: undefined,
              }}
              text=""
              unavailable="Models unavailable"
            />
          </Foot>
        }
      >
        <div data-testid="thread" />
      </OverLog>
    );

    const footer = host.querySelector('[data-slot="chat-footer"]');
    const scope = [...host.querySelectorAll("div")].find(
      (el) =>
        el.textContent === "About Invoices" &&
        el.firstElementChild?.tagName === "SPAN"
    );
    const notice = [...host.querySelectorAll("div")].find(
      (el) =>
        el.textContent?.includes("Models unavailable") &&
        el.querySelector("button")?.textContent === "Try again"
    );
    const standalone = await renderInRouter(
      <ModelsUnavailableNotice onRetry={nothing} text="Offline" />
    );

    expect({
      footer: effectivePointerEvents(footer),
      roomWrapper: effectivePointerEvents(scope?.parentElement),
      scopeHasGround: hasStyle(scope, ownGround),
      scopeHasCardBg: hasStyle(scope, expected.cardBg),
      scopePointer: effectivePointerEvents(scope),
      noticeHasGround: hasStyle(notice, ownGround),
      noticeHasCardBg: hasStyle(notice, expected.cardBg),
      noticePointer: effectivePointerEvents(notice),
      questionnaire: effectivePointerEvents(
        host.querySelector('[data-slot="questionnaire"]')
      ),
      failureNote: effectivePointerEvents(
        host.querySelector('[data-slot="chat-note"]')
      ),
      standaloneNoticeHasGround: hasStyle(
        standalone.firstElementChild,
        ownGround
      ),
    }).toStrictEqual({
      footer: "none",
      roomWrapper: "none",
      scopeHasGround: true,
      scopeHasCardBg: true,
      scopePointer: "auto",
      noticeHasGround: true,
      noticeHasCardBg: true,
      noticePointer: "auto",
      questionnaire: "auto",
      failureNote: "auto",
      standaloneNoticeHasGround: true,
    });
  });

  it("lets ChatSkillSuggestion shrink to auto width with composer insets and pointer interaction", async () => {
    const host = await renderInRouter(
      <OverLog
        foot={
          <ChatSkillSuggestion
            chatId="chat-1"
            idle
            onHide={nothing}
            userId="user-1"
          />
        }
      >
        <div data-testid="thread" />
      </OverLog>,
      {
        skills: {
          suggestedSkill: async () => await Promise.resolve("proposal-1"),
        },
      }
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const item = host.querySelector('[data-slot="item"]');
    expect({
      widthAuto: hasStyle(item, expected.widthAuto),
      composerInset: hasStyle(item, expected.columnInset),
      pointer: effectivePointerEvents(item),
    }).toStrictEqual({
      widthAuto: true,
      composerInset: true,
      pointer: "auto",
    });
  });

  it("aligns BrainQuestions to composer insets in both panel and full-screen column layouts", async () => {
    const panelHost = await renderInRouter(
      <OverLog
        foot={
          <BrainQuestions
            gaps={[gap]}
            identity={{ role: "admin" }}
            onChanged={nothing}
          />
        }
      >
        <div data-testid="thread" />
      </OverLog>
    );
    const columnHost = await renderInRouter(
      <OverLog
        foot={
          <BrainQuestions
            gaps={[gap]}
            identity={{ role: "admin" }}
            inColumn
            onChanged={nothing}
          />
        }
      >
        <div data-testid="thread" />
      </OverLog>
    );

    const panelSection = panelHost.querySelector("section");
    const columnSection = columnHost.querySelector("section");
    expect({
      panelInset: hasStyle(panelSection, expected.panelInset),
      columnInset: hasStyle(columnSection, expected.columnInset),
      panelPointer: effectivePointerEvents(panelSection),
      columnPointer: effectivePointerEvents(columnSection),
    }).toStrictEqual({
      panelInset: true,
      columnInset: true,
      panelPointer: "auto",
      columnPointer: "auto",
    });
  });
});
