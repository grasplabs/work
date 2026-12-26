// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  chatWidth,
  closeChat,
  expandChat,
  leaveExpandedChat,
  openChat,
  resetChatLayout,
  resizeChat,
} from "../../chat/chat-layout.ts";
import { Panels } from "./panels.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const dock = async (direction = "ltr") => {
  const host = document.createElement("div");
  host.style.direction = direction;
  document.body.append(host);
  const root = createRoot(host);
  const close = vi.fn<() => void>();
  const expand = vi.fn<() => void>();
  const resize = vi.fn<(width: number) => void>();
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <Panels
          card="Page"
          panels="Chat"
          open
          width={400}
          min={340}
          max={600}
          covered={false}
          narrow={false}
          aside={false}
          resizeLabel="Resize chat"
          keep={{ current: 0 }}
          onNarrowChange={vi.fn<() => void>()}
          onCrowdedChange={vi.fn<() => void>()}
          onClose={close}
          onExpand={expand}
          onWidthChange={resize}
        />
      </I18nProvider>
    );
    await Promise.resolve();
  });
  const grip = host.querySelector<HTMLElement>('[role="separator"]');
  const page = grip?.previousElementSibling;
  const chat = grip?.nextElementSibling;
  if (!grip || !page || !chat) {
    throw new Error("Expected the resize handle between the page and chat");
  }
  // Give the resizer real hit areas and room to capture the pointer in happy-dom.
  page.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
  grip.getBoundingClientRect = () => new DOMRect(800, 0, 6, 600);
  chat.getBoundingClientRect = () => new DOMRect(806, 0, 400, 600);
  const pointer = (type: string, clientX: number) => {
    act(() => {
      grip.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          buttons: type === "pointerdown" || type === "pointermove" ? 1 : 0,
          clientX,
          clientY: 300,
        })
      );
    });
  };
  pointer("pointerdown", 803);
  expect(grip.hasPointerCapture(1)).toBeTruthy();
  return { grip, pointer, close, expand, resize };
};

/** Whether the panels can be resized, as only at rest beside the page, right after each of `steps` is shown. */
const restingAfter = (
  steps: { panels: string | undefined; open: boolean }[]
): boolean[] => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  return steps.map(({ panels, open }) => {
    act(() => {
      root.render(
        <I18nProvider i18n={i18n}>
          <Panels
            card="Page"
            panels={panels}
            open={open}
            width={400}
            min={340}
            max={600}
            covered={false}
            narrow={false}
            aside={false}
            resizeLabel="Resize chat"
            keep={{ current: 0 }}
            onNarrowChange={vi.fn<() => void>()}
            onCrowdedChange={vi.fn<() => void>()}
          />
        </I18nProvider>
      );
    });
    const grip = host.querySelector('[role="separator"]');
    return grip !== null && grip.getAttribute("aria-disabled") !== "true";
  });
};

describe(Panels, () => {
  it("stand beside the page at once where it brings them open, and come in where the person opens them", () => {
    expect({
      brought: restingAfter([
        { panels: undefined, open: true },
        { panels: "Chat", open: true },
      ]),
      opened: restingAfter([
        { panels: "Chat", open: false },
        { panels: "Chat", open: true },
      ]),
    }).toStrictEqual({ brought: [false, true], opened: [false, false] });
  });

  it("cancels a pull to close when the pointer is cancelled", async () => {
    const { pointer, close, resize } = await dock();
    pointer("pointermove", 920);
    pointer("pointercancel", 920);
    pointer("pointerup", 980);
    expect(close).not.toHaveBeenCalled();
    expect(resize).not.toHaveBeenCalled();
  });

  it("cancels the drag when pointer capture is lost mid-pull", async () => {
    const { grip, pointer, close, resize } = await dock();
    pointer("pointermove", 920);
    act(() => {
      grip.dispatchEvent(
        new PointerEvent("lostpointercapture", { pointerId: 1, bubbles: true })
      );
    });
    pointer("pointermove", 980);
    pointer("pointerup", 980);
    expect(close).not.toHaveBeenCalled();
    expect(resize).not.toHaveBeenCalled();
  });

  it.each([
    { edge: "close", direction: "ltr", short: 926, past: 927, back: 803 },
    { edge: "expand", direction: "ltr", short: 540, past: 539, back: 803 },
    { edge: "close", direction: "rtl", short: 680, past: 679, back: 803 },
    { edge: "expand", direction: "rtl", short: 1066, past: 1067, back: 803 },
  ] as const)(
    "goes ($edge, $direction) the moment a pull is past the edge, lets the drag go, and hears nothing more of it",
    async ({ edge, direction, short, past, back }) => {
      const { grip, pointer, resize, ...calls } = await dock(direction);
      const commit = calls[edge];
      pointer("pointermove", short);
      expect(commit).not.toHaveBeenCalled();
      pointer("pointermove", past);
      expect(commit).toHaveBeenCalledOnce();
      expect(grip.hasPointerCapture(1)).toBeFalsy();
      // The button is still down: neither going back nor letting go resizes.
      pointer("pointermove", back);
      pointer("pointerup", back);
      expect(
        calls.close.mock.calls.length + calls.expand.mock.calls.length
      ).toBe(1);
      expect(resize).not.toHaveBeenCalled();
    }
  );

  it("resizes instead of expanding when pulled back before the edge gives", async () => {
    const { pointer, expand, resize } = await dock();
    pointer("pointermove", 560);
    pointer("pointermove", 703);
    pointer("pointerup", 703);
    expect(expand).not.toHaveBeenCalled();
    expect(resize.mock.calls).toStrictEqual([[500]]);
  });

  it("uses Escape to cancel the drag before the panel sees it", async () => {
    const { grip, pointer, close, resize } = await dock();
    const dismiss = vi.fn<() => void>();
    grip.addEventListener("keydown", dismiss);
    pointer("pointermove", 920);
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      grip.dispatchEvent(escape);
    });
    expect(escape.defaultPrevented).toBeTruthy();
    expect(grip.hasPointerCapture(1)).toBeFalsy();
    pointer("pointerup", 920);
    expect(dismiss).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(resize).not.toHaveBeenCalled();
  });

  it("resets chat width back to default after expanding to full screen and closing", () => {
    resetChatLayout();
    openChat("docked");
    resizeChat(chatWidth.max);
    expandChat(true, { resetWidth: true });
    closeChat();
    openChat("docked");
    expect(
      JSON.parse(localStorage.getItem("grasp.chat.layout") ?? "{}")
    ).toMatchObject({ width: chatWidth.initial, expanded: false });

    // Closing from normal full screen also resets width so reopening isn't stuck wide.
    resizeChat(chatWidth.max);
    expandChat(true);
    closeChat();
    expect(
      JSON.parse(localStorage.getItem("grasp.chat.layout") ?? "{}")
    ).toMatchObject({ width: chatWidth.initial, expanded: false });

    // Navigating while chat is full screen closes the overlay and resets width;
    // docked (non-expanded) chat stays open across page navigation.
    openChat("docked");
    resizeChat(520);
    leaveExpandedChat();
    expect(
      JSON.parse(localStorage.getItem("grasp.chat.layout") ?? "{}")
    ).toMatchObject({ open: true, width: 520, expanded: false });

    expandChat(true);
    leaveExpandedChat();
    expect(
      JSON.parse(localStorage.getItem("grasp.chat.layout") ?? "{}")
    ).toMatchObject({ open: false, width: chatWidth.initial, expanded: false });
    resetChatLayout();
  });
});
