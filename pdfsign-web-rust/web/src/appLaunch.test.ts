import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppPrompt, canRunApp, FIRST_WAIT_MS, LaunchWatch, SEEN_WAIT_MS } from "./appLaunch";

const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";

function setup(opts: { ua?: string; seen?: boolean } = {}) {
  const shown: AppPrompt[] = [];
  const opened: string[] = [];
  let seen = opts.seen ?? false;
  const w = new LaunchWatch({
    canRun: () => canRunApp(opts.ua ?? WIN),
    seen: () => seen,
    remember: () => {
      seen = true;
    },
    open: (l) => opened.push(l),
    show: (p) => shown.push(p),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  });
  return { w, shown, opened, last: () => shown[shown.length - 1] ?? null, isSeen: () => seen };
}

describe("LaunchWatch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("asks after 8 s when the app has not claimed the job", () => {
    const t = setup();
    t.w.launch("pdfsign://v1/sign?t=a");
    expect(t.opened).toEqual(["pdfsign://v1/sign?t=a"]);
    vi.advanceTimersByTime(FIRST_WAIT_MS - 1);
    expect(t.last()).toBe(null);
    vi.advanceTimersByTime(1);
    expect(t.last()).toBe("missing");
  });

  it("never asks when the app claims in time, and remembers the computer", () => {
    const t = setup();
    t.w.launch("pdfsign://x");
    vi.advanceTimersByTime(3000);
    t.w.claimed();
    vi.advanceTimersByTime(30000);
    expect(t.shown.includes("missing")).toBe(false);
    expect(t.isSeen()).toBe(true);
  });

  it("closes the modal when the app claims while it is open", () => {
    const t = setup();
    t.w.launch("pdfsign://x");
    vi.advanceTimersByTime(FIRST_WAIT_MS);
    expect(t.last()).toBe("missing");
    t.w.claimed();
    expect(t.last()).toBe(null);
    expect(t.isSeen()).toBe(true);
  });

  it("re-opening the app sends the link again and counts again", () => {
    const t = setup();
    t.w.launch("pdfsign://x");
    vi.advanceTimersByTime(FIRST_WAIT_MS);
    t.w.launch("pdfsign://x");
    expect(t.opened.length).toBe(2);
    expect(t.last()).toBe(null);
    vi.advanceTimersByTime(FIRST_WAIT_MS - 1);
    expect(t.last()).toBe(null);
    vi.advanceTimersByTime(1);
    expect(t.last()).toBe("missing");
  });

  it("waits 15 s and says the app did not open on a computer that has it", () => {
    const t = setup({ seen: true });
    t.w.launch("pdfsign://x");
    vi.advanceTimersByTime(FIRST_WAIT_MS);
    expect(t.last()).toBe(null);
    vi.advanceTimersByTime(SEEN_WAIT_MS - FIRST_WAIT_MS);
    expect(t.last()).toBe("stuck");
  });

  for (const [name, ua] of [["Mac", MAC], ["iPhone", IPHONE], ["Android", ANDROID]]) {
    it(`shows the Windows-only notice at once on ${name}, without opening a link`, () => {
      const t = setup({ ua });
      expect(t.w.blocked()).toBe(true);
      t.w.launch("pdfsign://x");
      expect(t.last()).toBe("unsupported");
      expect(t.opened).toEqual([]);
      vi.advanceTimersByTime(60000);
      expect(t.last()).toBe("unsupported");
    });
  }

  it("does not block Windows", () => {
    expect(setup().w.blocked()).toBe(false);
  });
});
