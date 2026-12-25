// Evenness. A clock that turns the browser's frames into even steps of time, and a keeper that finds out how much this machine
// can do without ever being late, and then stays below that.

const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

/**
 * Hand it the time of every frame (what requestAnimationFrame says, in milliseconds) and it answers how many seconds to go on.
 * A picture that comes too late cannot be helped any more. But to make up for it with one double step is a second jolt: so he goes on
 * at his own pace, and what he is behind by then is made up for over the next half second, where nobody sees it.
 */
export function createClock() {
  const gaps = new Array(9).fill(1 / 60);
  let at = 0;
  let last = 0;
  let behind = 0;
  return (now) => {
    const real = last ? (now - last) / 1000 : 1 / 60;
    last = now;
    if (!(real > 0)) return 0;
    if (real > 0.25) {
      // Nobody was looking for a while.
      behind = 0;
      return middle(gaps);
    }
    gaps[at++ % gaps.length] = real;
    const usual = middle(gaps);
    behind += real - usual;
    let more = Math.max(-0.15 * usual, Math.min(0.15 * usual, behind * 0.12));
    // Where frames are late all the time it is no use pretending.
    if (behind - more > 0.1) more = behind - 0.1;
    behind -= more;
    return usual + more;
  };
}

const FIRST = 6000; // for how long all has to go well before a step up is tried, in milliseconds
const PROVED = 8000; // and after so long on a step it is known to go well there
/**
 * Finds out how much fits in a frame. It begins at `level` 0, everything, and goes a level down (up to `levels` - 1) as soon as frames
 * come late one after another, or one now and then, again and again. When all goes well for a while it tries the step up again; after a
 * try that failed it waits three times as long before the next one: whoever keeps feeling for the edge falls over it all the time.
 * What only took a moment is over soon: a step on which all went well before is tried again after a short while. So is one
 * for which there is much less to do now.
 * A screen may be slow itself: a phone that saves power, or one that holds a page back until somebody touches it. So before anything is
 * given up it is asked: nothing is painted for a frame or two (`hold`), and when those take as long, it was the screen all along.
 * tick(now, busy, load): every frame. busy: something plays that has to be smooth; then it only ever goes down. load: how much there is
 * to paint, in any measure. Answers the level.
 */
export function createKeeper({ levels = 4, level = 0 } = {}) {
  const gaps = new Float64Array(60).fill(16.7);
  let at = 0;
  let last = 0;
  let late = 0; // how many of the last frames were late, the newest count most
  let often = 0; // and how many of the last few hundred
  let quiet = 0; // for how long none was
  let clock = 0; // all frames so far, in milliseconds
  let tried = -1e9;
  let deaf = 0; // for so many frames nothing is concluded
  let long = 0; // so many frames took so long that nobody can have been looking
  let stuck = 0;
  let fall = null; // where it stood when it began to go down, and how long a frame took then
  let asked = -1e9; // when the screen was asked last
  let empty = 0; // and the quickest frame then
  let vain = { mean: 0, wait: 30000, until: 0 }; // how slow it was when nothing helped, and until when that is not tried once more
  const free = []; // what frames took in which nothing was painted
  const steps = Array.from({ length: levels }, () => ({ wait: FIRST, good: 0, much: Infinity }));
  /** How long the last two dozen frames took, on the average, and whether all of them took as long. */
  const lately = () => {
    const list = Array.from({ length: 24 }, (_, i) => gaps[(at - 1 - i + 60) % 60]);
    const mean = list.reduce((a, b) => a + b) / 24;
    return { mean, even: list.filter((g) => Math.abs(g - mean) < 0.12 * mean).length > 19 };
  };
  const settle = (frames) => {
    late = often = quiet = 0;
    // What is on its way to the screen was still painted as before: wait and see what this step does.
    deaf = frames;
  };
  const me = {
    get level() { return level; },
    set level(v) {
      level = v;
      fall = null;
    },
    /** What this screen does at its best, in milliseconds a frame. */
    best: 16.7,
    late: 0,
    /** In so many frames from now on nothing is to be painted: tell `idle` how long they took. */
    hold: 0,
    /** The next few frames may be late for another reason, one that passes: somebody is being made, say. */
    excuse(frames = 3) { deaf = Math.max(deaf, frames); },
    /** A frame in which nothing was painted took so long. The quickest of those show the screen's own pace, which may be a slow one: a phone that saves power. */
    idle(gap) {
      if (!(gap > 3 && gap < 250)) return;
      if (me.hold > 0) {
        empty = Math.min(empty, gap);
        me.hold = empty < me.best * 1.3 ? 0 : me.hold - 1;
        // As slow with nothing to do: then that is how this screen is, and nothing was late.
        if (!me.hold && empty > me.best * 1.3) {
          me.best = empty;
          gaps.fill(empty);
          fall = null;
          settle(3);
        }
        return;
      }
      if (free.length > 30) return;
      free.push(gap);
      free.sort((a, b) => a - b);
      if (free.length > 3 && free[1] < free[0] * 1.15) me.best = free[0];
    },
    tick(now, busy, load) {
      const gap = now - last;
      last = now;
      return me.frame(gap, busy, load);
    },
    /** The same, for whoever knows how long the frame took. */
    frame(gap, busy = false, load = 1) {
      if (!(gap > 0) || me.hold > 0) return level;
      // Nobody was looking for a while. Unless it goes on like that: then it is a machine that takes so long for every picture.
      long = gap > 250 ? long + 1 : 0;
      if (long && long < 4) {
        late = 0;
        return level;
      }
      gaps[at++ % 60] = Math.min(gap, 250);
      clock += gap;
      // The quickest of them are the screen's own pace; the very quickest may be a frame that makes up for a late one. That a screen
      // is slower than was thought is only believed when there is nothing left to leave out: else a machine that never keeps up
      // would take its own pace for the screen's.
      if (at % 30 === 0) {
        const quick = Math.max(4, [...gaps].sort((a, b) => a - b)[8]);
        if (quick < me.best * 1.25 || (level === levels - 1 && ++stuck > 3)) me.best = quick;
        if (level < levels - 1) stuck = 0;
      }
      const was = gap > me.best * 1.45 ? Math.min(3, Math.round(gap / me.best) - 1) : 0;
      me.late += was;
      if (deaf > 0) {
        deaf--;
        return level;
      }
      const here = steps[level];
      late += was - late * 0.028;
      often += (was ? 1 : 0) - often / 600;
      quiet = was ? 0 : quiet + gap;
      if (!was) here.good += gap;
      if (quiet > 2000) fall = null;
      const trying = clock - tried < PROVED; // it went up only a moment ago: then a little is enough to go back
      if (late > (busy ? 1.9 : 2.8) || often > (trying ? 3 : 9)) {
        // Several of them in a row: is it the screen?
        if (clock - asked > 4000 && [1, 2, 3].every((i) => gaps[(at - i + 60) % 60] > 1.3 * me.best)) {
          asked = clock;
          empty = Infinity;
          me.hold = 2;
          return level;
        }
        const { mean, even } = lately();
        // Not long ago nothing at all helped, and it is no worse now.
        if (clock < vain.until && mean < 1.2 * vain.mean) {
          settle(30);
          return level;
        }
        fall ??= { level, mean };
        if (level === levels - 1) {
          if (even && mean > 0.88 * fall.mean) {
            // Nothing of what was left out has helped. So it is the screen that is slow, or something else on this machine: everything is
            // painted again, and evenly at that pace.
            vain = { mean, wait: vain.wait * 2, until: clock + vain.wait };
            level = fall.level;
            me.best = mean;
            fall = null;
            settle(12);
          }
        } else {
          here.much = load;
          if (trying) {
            here.good = 0;
            here.wait = Math.min(here.wait * 3, 600000);
          }
          level++;
          settle(12);
        }
      } else if (level > 0 && !busy) {
        // Back at once to where all went well before, whatever that was.
        let to = level - 1;
        while (to > 0 && steps[to].good < PROVED) to--;
        const known = steps[to].good >= PROVED;
        const next = steps[level - 1];
        if (quiet > (known || load < 0.7 * next.much ? 2500 : next.wait)) {
          level = known ? to : level - 1;
          tried = clock;
          settle(4);
        }
      }
      return level;
    },
  };
  return me;
}
