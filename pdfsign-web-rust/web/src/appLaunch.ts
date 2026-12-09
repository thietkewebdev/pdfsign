/**
 * Knowing whether the PDFSign app opened after the page sent a pdfsign:// link.
 *
 * The browser never says whether a custom-protocol app exists, and blur / visibilitychange
 * also fire for Chrome's own "Mở PDFSign?" prompt. So the only signal is the job state the
 * page already polls: once the app fetches its launch link, the job is claimed.
 */

export const APP_SEEN_KEY = "pdfsign_app_seen";
/** Older builds stored the flag under this name. */
const LEGACY_APP_SEEN_KEY = "pdfsign.appSeen";

/** Wait before asking a computer that has never opened the app. */
export const FIRST_WAIT_MS = 8000;
/** The app has opened here before: give it longer (it may be closed or blocked). */
export const SEEN_WAIT_MS = 15000;

export function appSeenHere(): boolean {
  try {
    return localStorage.getItem(APP_SEEN_KEY) === "1" || localStorage.getItem(LEGACY_APP_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberAppSeen() {
  try {
    localStorage.setItem(APP_SEEN_KEY, "1");
  } catch {
    /* private mode */
  }
}

/** The signing app ships for Windows only: Mac, Linux, phones and tablets cannot run it. */
export function canRunApp(ua: string = typeof navigator !== "undefined" ? navigator.userAgent : ""): boolean {
  return /Windows NT/i.test(ua) && !/Windows Phone|Mobile/i.test(ua);
}

/** Which modal to show: none, the app may be missing ("missing"/"stuck"), or this device cannot run it. */
export type AppPrompt = null | "missing" | "stuck" | "unsupported";

export type LaunchWatchDeps = {
  canRun: () => boolean;
  seen: () => boolean;
  remember: () => void;
  open: (link: string) => void;
  show: (prompt: AppPrompt) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
};

/**
 * One launch at a time: `launch` sends the link and starts the countdown, `claimed` (from the
 * poll) cancels it and hides the modal, whenever it arrives.
 */
export class LaunchWatch {
  private timer: unknown = null;
  private done = false;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;

  constructor(private readonly d: LaunchWatchDeps) {
    this.setTimer = d.setTimer ?? ((fn, ms) => window.setTimeout(fn, ms));
    this.clearTimer = d.clearTimer ?? ((id) => window.clearTimeout(id as number));
  }

  /** True when this device cannot run the app: the caller shows the modal and sends nothing. */
  blocked(): boolean {
    if (this.d.canRun()) return false;
    this.d.show("unsupported");
    return true;
  }

  /** Send (or resend) the pdfsign:// link and count again. */
  launch(link: string) {
    if (this.blocked()) return;
    this.done = false;
    this.stop();
    this.d.show(null);
    this.d.open(link);
    const seen = this.d.seen();
    this.timer = this.setTimer(() => {
      this.timer = null;
      if (!this.done) this.d.show(seen ? "stuck" : "missing");
    }, seen ? SEEN_WAIT_MS : FIRST_WAIT_MS);
  }

  /** The app claimed the job: close the modal and remember this computer has the app. */
  claimed() {
    if (this.done) return;
    this.done = true;
    this.stop();
    this.d.remember();
    this.d.show(null);
  }

  stop() {
    if (this.timer != null) this.clearTimer(this.timer);
    this.timer = null;
  }
}
