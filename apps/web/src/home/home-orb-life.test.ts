import { describe, expect, it } from "vite-plus/test";

import {
  blinkEnvelope,
  blinkInterval,
  clearOrbPointer,
  createOrbLife,
  idleGlanceAt,
  isDoubleBlink,
  noteOrbPointer,
  POINTER_HOLD_S,
  pointerToOrbGaze,
  REST_GAZE_X,
  REST_GAZE_Y,
  REST_LIFE_FRAME,
  setOrbButtonHover,
  stepOrbLife,
} from "./home-orb-life.ts";

describe("Home shutter Orb living eyes", () => {
  it("schedules deterministic blinks in 3.2–5.5 s with double-blinks about 1 in 5", () => {
    const intervals = Array.from({ length: 25 }, (_, i) => blinkInterval(i));
    const again = Array.from({ length: 25 }, (_, i) => blinkInterval(i));
    const doubleCount = Array.from({ length: 25 }, (_, i) =>
      isDoubleBlink(i)
    ).filter(Boolean).length;

    // A double-blink closes, opens briefly in the middle, then closes a second time.
    const doubleFirstPeak = blinkEnvelope(0.058, true);
    const doubleMidGap = blinkEnvelope(0.2, true);
    const doubleSecondPeak = blinkEnvelope(0.32, true);
    const doubleAfter = blinkEnvelope(0.45, true);

    expect({
      deterministic: intervals,
      allInRange: intervals.every((s) => s >= 3.2 && s <= 5.5),
      varied: new Set(intervals.map((s) => s.toFixed(3))).size > 15,
      doubleCount,
      doubleFirstPeak: doubleFirstPeak > 0.85,
      doubleMidGap,
      doubleSecondPeak: doubleSecondPeak > 0.8,
      doubleAfter,
    }).toStrictEqual({
      deterministic: again,
      allInRange: true,
      varied: true,
      doubleCount: 5,
      doubleFirstPeak: true,
      doubleMidGap: 0,
      doubleSecondPeak: true,
      doubleAfter: 0,
    });
  });

  it("tracks pointer direction smoothly within natural eye bounds and relaxes into curious idle glances", () => {
    const farLeft = pointerToOrbGaze(-5000, 300, 500, 300, 1);
    const farRight = pointerToOrbGaze(5000, 300, 500, 300, 1);
    const above = pointerToOrbGaze(500, 0, 500, 300, 1);
    const below = pointerToOrbGaze(500, 600, 500, 300, 1);

    const life = createOrbLife();
    noteOrbPointer(life, pointerToOrbGaze(100, 100, 500, 300, 1));
    let frame = REST_LIFE_FRAME;
    for (let i = 0; i < 20; i += 1) {
      frame = stepOrbLife(life, 0.03, false);
    }
    const followingLeftUp = { dx: frame.dx, dy: frame.dy };

    // After pointer stillness past POINTER_HOLD_S, gaze relaxes into idle glances.
    noteOrbPointer(life, pointerToOrbGaze(900, 300, 500, 300, 1));
    for (let i = 0; i < 15; i += 1) {
      frame = stepOrbLife(life, 0.03, false);
    }
    const followingRight = frame.dx;

    // Advance well past POINTER_HOLD_S without new pointer moves.
    const relaxSteps = Math.ceil((POINTER_HOLD_S + 3.4) / 0.03);
    for (let i = 0; i < relaxSteps; i += 1) {
      frame = stepOrbLife(life, 0.03, false);
    }
    const relaxedWeight = life.pointerWeight;

    // Idle glance schedule includes an upward peek at the speech bubble (~2.5–4.8 s).
    const bubblePeek = idleGlanceAt(3.2);

    expect({
      clampedBounds:
        farLeft.x >= -1 &&
        farLeft.x <= -0.95 &&
        farRight.x <= 1 &&
        farRight.x >= 0.95 &&
        above.y > 0.7 &&
        below.y < -0.7,
      followsLeftUp: followingLeftUp.dx < -0.6 && followingLeftUp.dy > 0.5,
      followsRight: followingRight > 0.5,
      relaxedToIdle: relaxedWeight < 0.05,
      bubblePeekUp: bubblePeek.y > 0.6 && bubblePeek.x < 0,
    }).toStrictEqual({
      clampedBounds: true,
      followsLeftUp: true,
      followsRight: true,
      relaxedToIdle: true,
      bubblePeekUp: true,
    });
  });

  it("brightens on hover proximity, smiles softly on direct hover, blinks organically, and stays still when quiet", () => {
    const life = createOrbLife();

    // Nearby pointer widens eye aperture slightly without full smile.
    noteOrbPointer(life, pointerToOrbGaze(500, 220, 500, 300, 1));
    let nearFrame = REST_LIFE_FRAME;
    for (let i = 0; i < 25; i += 1) {
      nearFrame = stepOrbLife(life, 0.02, false);
    }

    // Direct hover over the Orb adds a gentle welcoming smile and perk-up.
    setOrbButtonHover(life, true);
    let hoverFrame = REST_LIFE_FRAME;
    for (let i = 0; i < 25; i += 1) {
      hoverFrame = stepOrbLife(life, 0.02, false);
    }

    setOrbButtonHover(life, false);
    clearOrbPointer(life);

    // Stepping across the first blink interval hits a clean blink peak then reopens.
    let maxBlink = 0;
    let frame = REST_LIFE_FRAME;
    for (let i = 0; i < 220; i += 1) {
      frame = stepOrbLife(life, 0.02, false);
      maxBlink = Math.max(maxBlink, frame.blink);
    }

    const quietFrame = stepOrbLife(life, 0.02, true);

    // Explicit breathTime locks vertical rail settle directly to the engine's 2.15 rad/s phase.
    const syncedLife = createOrbLife();
    const peakTime = Math.PI / 2 / 2.15;
    const troughTime = (3 * Math.PI) / 2 / 2.15;
    const atPeak = stepOrbLife(syncedLife, 0, false, peakTime);
    const atTrough = stepOrbLife(syncedLife, 0, false, troughTime);

    expect({
      nearBrightens: nearFrame.aperture > 1.02 && nearFrame.smile === 0,
      directHoverSmiles: hoverFrame.smile > 0.12 && hoverFrame.bodyYOffset < 0,
      blinkedCleanly: maxBlink > 0.85 && frame.blink === 0,
      quietStaysResting:
        quietFrame.dx === REST_GAZE_X &&
        quietFrame.dy === REST_GAZE_Y &&
        quietFrame.blink === 0 &&
        quietFrame.smile === 0,
      breathSyncedPeak: Math.abs(atPeak.bodyYOffset + 0.35) < 0.001,
      breathSyncedTrough: Math.abs(atTrough.bodyYOffset - 0.35) < 0.001,
    }).toStrictEqual({
      nearBrightens: true,
      directHoverSmiles: true,
      blinkedCleanly: true,
      quietStaysResting: true,
      breathSyncedPeak: true,
      breathSyncedTrough: true,
    });
  });
});
