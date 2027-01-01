import {
  EMPTY_INTERCEPTION_NOTICE,
  EMPTY_SESSION_STATE,
  PREFERENCES_STORAGE_KEY,
  SESSION_STORAGE_KEY,
  type ArmTargetSnapshot,
  type ContinueBuildInput,
  type HeaderDraft,
  type InterceptionNotice,
  type PanelCommand,
  type RequestRecord,
  type SessionEvent,
  type SessionState,
  type StoplightPreferences,
  type WorkerEvent,
} from "../shared/types";
import {
  allowlistSiteOrigin,
  getOrigin,
  headersToText,
  httpOrigin,
  isBodyEdited,
  normalizeOrigins,
  parseHeaderText,
  requestPathLabel,
  restoreOriginalNewlines,
  sameHeaders,
} from "../shared/utils";
import type { StoplightWasmApi } from "../shared/wasm";

const CDP_PROTOCOL_VERSION = "1.3";
const MAX_BODY_PREVIEW_BYTES = 1024 * 1024;
// After a page load, an old page with a slow unload handler can let go of its
// requests a little later. Held requests are re-checked for this long.
// A request that Chrome reports as cancelled is checked again after the same time.
const CANCELLED_REQUEST_RECHECK_MS = 2_000;
const MAX_TRACKED_FETCH_CALLS = 500;
// A page that reloads by itself this often in a row, each time this soon after the last, is
// stuck. See endReloadLoop.
// For one run only: no page reloads this often, so the repair is off.
const RELOAD_LOOP_LENGTH = Infinity;
const RELOAD_LOOP_GAP_MS = 10_000;

type DebuggerTarget = { tabId: number; sessionId?: string };

const FETCH_PATTERNS = [
  { resourceType: "XHR", requestStage: "Request" },
  { resourceType: "Fetch", requestStage: "Request" },
];
// Bounds the bookkeeping for the unheld-traffic notice on very busy pages.
const MAX_TRACKED_REQUESTS = 2_000;
// Child targets (cross-site frames and workers) start paused until Stoplight has
// set up interception in them, so their first request cannot slip past.
const AUTO_ATTACH_PARAMS = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };

// Only Chrome 125+ can address a child session through chrome.debugger.
// Check the extension worker's own browser before asking Chrome to pause children.
function supportsChildSessions(): boolean {
  const match = /\b(?:Chrome|Chromium|HeadlessChrome)\/(\d+)\./u.exec(globalThis.navigator?.userAgent ?? "");
  return match !== null && Number(match[1]) >= 125;
}

interface AttachedToTargetEvent {
  sessionId: string;
  targetInfo: { type: string; url?: string };
  waitingForDebugger?: boolean;
}

/** The session summary kept in session storage. It never holds captured requests. */
type StoredSessionState = Omit<SessionState, "queue" | "updatedAtMs"> & {
  holdingRequests: boolean;
  updatedAtMs?: number;
};

interface PausedRequestEvent {
  requestId: string;
  request: {
    url: string;
    method: string;
    headers: Record<string, string | number | boolean>;
    postData?: string;
    hasPostData?: boolean;
    postDataEntries?: Array<{ bytes?: string }>;
  };
  resourceType?: string;
  networkId?: string;
  responseStatusCode?: number;
}

interface PendingRequest {
  session: DebuggerTarget;
  request: RequestRecord;
}

interface BodyCapture {
  text: string | null;
  status: "complete" | "unavailable" | "truncated";
  // "binary": the exact bytes are not valid UTF-8. "unverified": Chrome did not
  // expose the exact bytes, so its text preview may have dropped some of them.
  fidelity?: "binary" | "unverified";
}

type ContinueOutcome = "continued" | "cancelled" | "failed";

interface StorageAreaLike {
  get(
    keys?: string | string[] | Record<string, unknown> | null,
  ): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

interface DebuggerApiLike {
  attach(target: { tabId: number }, requiredVersion: string): Promise<void>;
  detach(target: { tabId: number }): Promise<void>;
  sendCommand(
    target: DebuggerTarget,
    method: string,
    commandParams?: Record<string, unknown>,
  ): Promise<unknown>;
}

type ArmableTab = Pick<chrome.tabs.Tab, "id" | "url" | "title">;

type ResolvedArmTarget = {
  snapshot: ArmTargetSnapshot;
  tab: ArmableTab | null;
};

interface TabsApiLike {
  query(queryInfo: chrome.tabs.QueryInfo): Promise<ArmableTab[]>;
  get(tabId: number): Promise<ArmableTab | undefined>;
  watchActiveTab(onChange: () => void): () => void;
}

export interface ControllerDependencies {
  wasm: StoplightWasmApi;
  debuggerApi: DebuggerApiLike;
  tabsApi: TabsApiLike;
  sessionStorage: StorageAreaLike;
  localStorage: StorageAreaLike;
  clock?: () => number;
}

export class StoplightController {
  private state: SessionState = EMPTY_SESSION_STATE;
  private preferences: StoplightPreferences = { allowlistsByOrigin: {} };
  private readonly pendingRequests = new Map<string, PendingRequest>();
  private readonly subscribers = new Set<(event: WorkerEvent) => void>();
  private stopWatchingActiveTab?: () => void;
  private targetRefreshGeneration = 0;
  private readonly continuingRequests = new Map<string, number>();
  private pauseQueue: Promise<void> = Promise.resolve();
  private stateWrite: Promise<void> = Promise.resolve();
  private preferencesWrite: Promise<void> = Promise.resolve();
  private persistedSnapshot: string | null = null;
  private sessionGeneration = 0;
  private detachIntent?: { tabId: number; reason: string };
  private armInFlight = false;
  private playAllInFlight = false;
  private readonly documentLoads = new Set<string>();
  /** For each frame in which a script loaded a page of the armed page's own origin: how often in a row it was this one. */
  private readonly ownLoads = new Map<string, { url: string; count: number; atMs: number }>();
  /** Network ids of fetch() calls. Chrome's Fetch domain labels them "XHR". */
  private readonly fetchCalls = new Set<string>();
  private recheckHeldUntilMs = 0;
  private heldRequestCheck: Promise<void> = Promise.resolve();
  private heldRequestCheckQueued = false;
  private interceptionNotice: InterceptionNotice = EMPTY_INTERCEPTION_NOTICE;
  // The allowlisted Fetch/XHR request Chrome announced last for each debugger session
  // and network id, until it is counted or answered. A redirect keeps the network id.
  private readonly watchedRequests = new Map<string, { method: string; url: string; held: boolean }>();
  // Under the same key, the calls Chrome paused before it announced them, as method and
  // address. With `keepalive` it announces redirected calls only after the last answer.
  private readonly pausedCalls = new Map<string, string[]>();
  // Debugger sessions ("" is the tab itself) where Fetch interception is on.
  // Traffic is only watched there, so the moment before Fetch.enable is not
  // reported as a request Chrome would not hold.
  private readonly holdingSessions = new Set<string>();
  private readonly childSessionsSupported = supportsChildSessions();
  // Child sessions that have ended. A pause from one still being captured is dropped.
  private readonly endedSessions = new Set<string>();

  constructor(private readonly deps: ControllerDependencies) {}

  subscribe(listener: (event: WorkerEvent) => void): () => void {
    this.subscribers.add(listener);
    if (!this.stopWatchingActiveTab) {
      this.stopWatchingActiveTab = this.deps.tabsApi.watchActiveTab(() => {
        if (this.subscribers.size) void this.refreshArmTarget();
      });
    }
    listener({ type: "state", state: this.state });
    listener({ type: "interception", notice: this.interceptionNotice });
    listener({ type: "holdReads", holdReads: this.preferences.holdReads === true });
    return () => {
      this.subscribers.delete(listener);
      if (!this.subscribers.size && this.stopWatchingActiveTab) {
        this.stopWatchingActiveTab();
        this.stopWatchingActiveTab = undefined;
        this.targetRefreshGeneration += 1;
      }
    };
  }

  getState(): SessionState {
    return this.state;
  }

  async hydrate(): Promise<void> {
    const sessionSnapshot = await this.deps.sessionStorage.get(SESSION_STORAGE_KEY);
    const preferencesSnapshot = await this.deps.localStorage.get(PREFERENCES_STORAGE_KEY);
    const stored = sessionSnapshot[SESSION_STORAGE_KEY] as StoredSessionState | undefined;
    const storedPreferences = preferencesSnapshot[
      PREFERENCES_STORAGE_KEY
    ] as StoplightPreferences | undefined;

    this.preferences = storedPreferences ?? { allowlistsByOrigin: {} };
    const { holdingRequests: _holdingRequests, ...storedState } = stored ?? {};
    // Captured requests are never stored, so a restarted worker starts with an
    // empty queue whatever an older snapshot held.
    this.state = stored ? { ...EMPTY_SESSION_STATE, ...storedState, queue: [] } : EMPTY_SESSION_STATE;
    this.persistedSnapshot = stored ? JSON.stringify(stored) : null;

    if (this.state.debuggerStatus === "attached" || this.state.debuggerStatus === "arming"
      || this.state.debuggerStatus === "error") {
      if (typeof this.state.tabId === "number") {
        // A service-worker restart can leave the debugger transport attached.
        // Detach it so any request Chrome still holds is released. An errored
        // session is detached too: a detach that failed on an earlier restart
        // leaves no stored queue to say whether Chrome still holds requests.
        const detached = await this.safeDetach(this.state.tabId);
        if (!detached) {
          await this.transition({
            type: "debuggerError",
            message: "The worker restarted but Chrome could not detach the previous session. Retry Detach to release held requests.",
            timestampMs: this.now(),
          });
          return;
        }
      }
      await this.transition({
        type: "debuggerDetached",
        reason: "The extension worker restarted. Re-arm the tab to continue intercepting.",
        timestampMs: this.now(),
      });
      return;
    }

    this.emitState();
  }

  async handleCommand(command: PanelCommand): Promise<void> {
    switch (command.type) {
      case "requestState":
        await this.refreshArmTarget();
        return;
      case "armActiveTab":
        await this.armActiveTab(command.expectedTabId, command.expectedTabUrl);
        return;
      case "detach":
        await this.detach("detached_from_panel");
        return;
      case "continueUnchanged":
        await this.continueRequest(command.requestId);
        return;
      case "continueRequest":
        await this.continueRequest(command.requestId, command.headerText, command.bodyText);
        return;
      case "continueAll":
        await this.continueAll();
        return;
      case "updateAllowlist":
        await this.updateAllowlist(command.origins, command.siteOrigin);
        return;
      case "setHoldReads":
        await this.setHoldReads(command.holdReads);
        return;
    }
  }

  async refreshArmTarget(): Promise<void> {
    const generation = ++this.targetRefreshGeneration;
    const target = await this.resolveCurrentArmTarget(generation);
    if (generation !== this.targetRefreshGeneration) {
      return;
    }
    await this.transition({
      type: "updateArmTarget",
      armTarget: target.snapshot,
      timestampMs: this.now(),
    });
  }

  async armActiveTab(expectedTabId?: number | null, expectedTabUrl?: string | null): Promise<void> {
    if (this.armInFlight) {
      return;
    }
    this.armInFlight = true;
    try {
      await this.armReviewedTab(expectedTabId, expectedTabUrl);
    } finally {
      this.armInFlight = false;
    }
  }

  private async armReviewedTab(expectedTabId?: number | null, expectedTabUrl?: string | null): Promise<void> {
    let generation = this.sessionGeneration;
    const target = await this.resolveCurrentArmTarget();
    if (generation !== this.sessionGeneration) {
      return;
    }
    await this.transition({
      type: "updateArmTarget",
      armTarget: target.snapshot,
      timestampMs: this.now(),
    });
    if (generation !== this.sessionGeneration) {
      return;
    }

    if (target.snapshot.status !== "ready" || typeof target.tab?.id !== "number") {
      this.emitError(
        target.snapshot.reason ?? "No supported http:// or https:// tab is available to arm.",
      );
      return;
    }

    if ((expectedTabId != null && expectedTabId !== target.tab.id)
      || (expectedTabUrl !== undefined && expectedTabUrl !== target.snapshot.tabUrl)) {
      this.emitError(
        "Arm target changed before arming. Review the shown target and try again.",
      );
      return;
    }

    if (target.tab.id === this.state.tabId && this.state.debuggerStatus === "attached") {
      return;
    }

    if (this.state.tabId && !["idle", "detached"].includes(this.state.debuggerStatus)) {
      if (!await this.detach("replaced_by_new_session")) {
        return;
      }
      generation = this.sessionGeneration;
    }

    const tab = target.tab;
    const targetTabId = tab.id;
    if (typeof targetTabId !== "number") {
      this.emitError("No supported http:// or https:// tab is available to arm.");
      return;
    }
    const session: DebuggerTarget = { tabId: targetTabId };
    generation = ++this.sessionGeneration;
    this.pauseQueue = Promise.resolve();
    let attached = false;

    try {
      await this.deps.debuggerApi.attach(session, CDP_PROTOCOL_VERSION);
      attached = true;

      const tabMetadata = await this.resolveTabMetadata(session);
      if (generation !== this.sessionGeneration) {
        await this.safeDetach(targetTabId);
        return;
      }
      if (!isSupportedTargetUrl(tabMetadata.url) || !tabMetadata.origin) {
        this.emitError("The active tab does not expose a usable origin.");
        await this.safeDetach(targetTabId);
        return;
      }
      if (target.snapshot.tabUrl && tabMetadata.url !== target.snapshot.tabUrl) {
        await this.safeDetach(targetTabId);
        await this.refreshArmTarget();
        this.emitError("Arm target changed before arming. Review the shown target and try again.");
        return;
      }

      const storedAllowlist = this.preferences.allowlistsByOrigin[tabMetadata.origin];
      const originAllowlist = storedAllowlist?.length
        ? storedAllowlist
        : [tabMetadata.origin];

      await this.transition({
        type: "beginArmSession",
        tabId: targetTabId,
        tabUrl: tabMetadata.url,
        tabTitle: tabMetadata.title,
        originAllowlist,
        timestampMs: this.now(),
      });
      if (generation !== this.sessionGeneration) {
        await this.safeDetach(targetTabId);
        return;
      }

      this.resetInterceptionNotice();
      await this.deps.debuggerApi.sendCommand(session, "Network.enable", {
        maxPostDataSize: MAX_BODY_PREVIEW_BYTES,
      });
      if (generation !== this.sessionGeneration) {
        await this.safeDetach(targetTabId);
        return;
      }
      if (await this.bypassServiceWorker(session)) {
        this.interceptionNotice = { ...this.interceptionNotice, serviceWorkerBypassed: true };
        this.emitInterceptionNotice();
      }
      await this.deps.debuggerApi.sendCommand(session, "Fetch.enable", {
        patterns: FETCH_PATTERNS,
      });
      if (generation !== this.sessionGeneration) {
        await this.safeDetach(targetTabId);
        return;
      }
      this.holdingSessions.add("");
      await this.autoAttachChildren(session);
      if (generation !== this.sessionGeneration) {
        await this.safeDetach(targetTabId);
        return;
      }

      await this.transition({
        type: "armSession",
        timestampMs: this.now(),
      });
    } catch (error) {
      if (this.state.tabId === targetTabId) {
        await this.transition({
          type: "debuggerError",
          message: toErrorMessage(error),
          timestampMs: this.now(),
        });
      }
      if (attached && this.state.debuggerStatus !== "attached") {
        await this.safeDetach(targetTabId);
      }
      this.emitError(toErrorMessage(error));
    }
  }

  async detach(reason: string): Promise<boolean> {
    const tabId = this.state.tabId;
    if (!tabId) {
      this.sessionGeneration += 1;
      return true;
    }

    const generation = this.sessionGeneration;
    const intent = { tabId, reason };
    this.detachIntent = intent;
    try {
      await this.deps.debuggerApi.detach({ tabId });
    } catch (error) {
      if (generation !== this.sessionGeneration) {
        return true;
      }
      if (!isAlreadyDetached(error)) {
        this.emitError(`Could not detach: ${toErrorMessage(error)}. Retry Detach to release interception.`);
        return false;
      }
    } finally {
      if (this.detachIntent === intent) {
        this.detachIntent = undefined;
      }
    }

    if (generation === this.sessionGeneration) {
      await this.finishDetach(reason);
    }
    return true;
  }

  private async finishDetach(reason: string): Promise<void> {
    this.sessionGeneration += 1;
    this.pauseQueue = Promise.resolve();
    this.pendingRequests.clear();
    this.continuingRequests.clear();
    this.documentLoads.clear();
    this.ownLoads.clear();
    this.fetchCalls.clear();
    this.recheckHeldUntilMs = 0;
    this.watchedRequests.clear();
    this.pausedCalls.clear();
    this.holdingSessions.clear();
    this.endedSessions.clear();
    await this.transition({
      type: "debuggerDetached",
      reason,
      timestampMs: this.now(),
    });
  }

  async handleDebuggerEvent(
    source: chrome.debugger.Debuggee,
    method: string,
    params: unknown,
  ): Promise<void> {
    if (method === "Target.attachedToTarget" && source.tabId === this.state.tabId) {
      // Handled in every state: a frame or worker waiting for the debugger must
      // always be let go, even while the session is in error.
      await this.onChildAttached(source, params as AttachedToTargetEvent);
      return;
    }
    if (source.tabId !== this.state.tabId
      || !["attached", "arming"].includes(this.state.debuggerStatus)) {
      return;
    }

    if (method === "Target.detachedFromTarget") {
      await this.onChildDetached(source, params as { sessionId?: string });
      return;
    }

    const session = this.toSession(source);
    if (method !== "Fetch.requestPaused") {
      this.trackUnheldTraffic(session, method, params);
      await this.onPageNetworkEvent(session, method, params);
      return;
    }

    const paused = params as PausedRequestEvent;
    if (paused.networkId) {
      const key = networkKey(session, paused.networkId);
      const watched = this.watchedRequests.get(key);
      if (watched && !watched.held && watched.method === paused.request.method && watched.url === paused.request.url) {
        watched.held = true;
      } else if (this.shouldPause(paused) && this.pausedCalls.size < MAX_TRACKED_REQUESTS) {
        const call = `${paused.request.method} ${paused.request.url}`;
        this.pausedCalls.set(key, [...this.pausedCalls.get(key) ?? [], call]);
      }
    }

    if (paused.responseStatusCode !== undefined || !this.shouldPause(paused)) {
      await this.resumeRequest(session, paused.requestId);
      return;
    }

    const generation = this.sessionGeneration;
    const receivedAtMs = this.now();
    // Queue before the first asynchronous body lookup to retain event arrival
    // order even when some payloads require a slower Network lookup.
    const pendingPause = this.pauseQueue.then(async () => {
      if (generation !== this.sessionGeneration) {
        return;
      }
      const capture = await this.resolvePostData(session, paused);
      if (generation !== this.sessionGeneration || this.endedSessions.has(session.sessionId ?? "")) {
        // The frame that sent it went away while it was being captured.
        return;
      }
      const request = this.describePausedRequest(paused, capture, receivedAtMs);
      this.pendingRequests.set(paused.requestId, { session, request });
      await this.transition({
        type: "queueRequest",
        request,
        timestampMs: this.now(),
      });
    }).catch((error) => {
      if (generation === this.sessionGeneration) {
        // A capture or persistence failure is never authorization to send a
        // matching request. Keep the debugger attached for explicit recovery.
        this.emitError(`${toErrorMessage(error)} Request remains held; use Continue Unchanged or Detach to recover.`);
      }
    });
    this.pauseQueue = pendingPause;
    await pendingPause;
  }

  async handleDebuggerDetach(
    source: chrome.debugger.Debuggee,
    reason: string,
  ): Promise<void> {
    if ((source as { sessionId?: unknown }).sessionId !== undefined) {
      // A child frame or worker session ending does not end the tab's session.
      return;
    }
    if (source.tabId !== this.state.tabId || this.state.debuggerStatus === "detached") {
      return;
    }

    const intent = this.detachIntent;
    const detachReason = reason === "canceled_by_user" && intent && intent.tabId === source.tabId
      ? intent.reason
      : reason;
    await this.finishDetach(detachReason);
  }

  async updateAllowlist(origins: string[], siteOrigin?: string | null): Promise<void> {
    const nextAllowlist = normalizeOrigins(origins);
    // Save under the site the panel showed for this list. The URL captured at arm
    // time goes stale when the armed tab navigates and after a detach.
    const currentSiteOrigin = httpOrigin(siteOrigin) ?? allowlistSiteOrigin(this.state);

    if (currentSiteOrigin) {
      const list = nextAllowlist.length ? nextAllowlist : [currentSiteOrigin];
      try {
        await this.persistPreferences({ allowlistsByOrigin: { [currentSiteOrigin]: list } });
      } catch (error) {
        this.emitError(`Could not save the allowlist: ${toErrorMessage(error)}. The list has not changed.`);
        // Puts the panel's box back to the unchanged list.
        this.emitState();
        return;
      }
    }

    await this.transition({
      type: "updateAllowlist",
      originAllowlist: nextAllowlist.length
        ? nextAllowlist
        : currentSiteOrigin
          ? [currentSiteOrigin]
          : [],
      timestampMs: this.now(),
    });
  }

  /** Once saved, applies to requests paused from then on. Requests already in the queue stay there. */
  async setHoldReads(holdReads: boolean): Promise<void> {
    try {
      await this.persistPreferences({ holdReads });
    } catch (error) {
      this.emitError(`Could not save Also hold reads: ${toErrorMessage(error)}. The setting has not changed.`);
    }
    // After a failed save this puts the panel's box back.
    for (const subscriber of this.subscribers) {
      subscriber({ type: "holdReads", holdReads: this.preferences.holdReads === true });
    }
  }

  async continueRequest(
    requestId: string,
    headerText?: string,
    bodyText?: string,
  ): Promise<void> {
    const generation = this.sessionGeneration;
    const held = this.pendingRequests.get(requestId)?.request;
    const outcome = await this.dispatchContinue(requestId, headerText, bodyText);
    if (outcome === "failed" || generation !== this.sessionGeneration) {
      return;
    }

    if (outcome === "cancelled") {
      await this.discardRequests([requestId]);
      const label = held ? `${held.method} ${requestPathLabel(held.url)}` : "This request";
      this.emitError(`${label} was cancelled by the page before it could be sent, for example by a reload. It was removed from the queue.`);
      return;
    }

    await this.transition({
      type: "continueRequest",
      requestId,
      timestampMs: this.now(),
    });
  }

  async continueAll(): Promise<void> {
    if (this.playAllInFlight) {
      return;
    }
    this.playAllInFlight = true;
    try {
      await this.continueAllOriginals();
    } finally {
      this.playAllInFlight = false;
    }
  }

  private async continueAllOriginals(): Promise<void> {
    const generation = this.sessionGeneration;
    const requestIds = this.state.queue.map((request) => request.id);
    const continued: string[] = [];
    const cancelled: string[] = [];

    for (const requestId of requestIds) {
      if (generation !== this.sessionGeneration) {
        return;
      }
      const outcome = await this.dispatchContinue(requestId);
      if (outcome === "continued") {
        continued.push(requestId);
      } else if (outcome === "cancelled") {
        // The page gave up on this one. Carry on with the rest of the queue.
        cancelled.push(requestId);
      }
    }

    if (generation !== this.sessionGeneration) {
      return;
    }

    await this.discardRequests(cancelled);
    if (continued.length && generation === this.sessionGeneration) {
      await this.transition({
        type: "continueAll",
        requestIds: continued,
        timestampMs: this.now(),
      });
    }
    if (cancelled.length && generation === this.sessionGeneration) {
      this.emitError(cancelled.length === 1
        ? "1 held request had already been cancelled by the page and was removed from the queue."
        : `${cancelled.length} held requests had already been cancelled by the page and were removed from the queue.`);
    }
  }

  private async dispatchContinue(
    requestId: string,
    headerText?: string,
    bodyText?: string,
  ): Promise<ContinueOutcome> {
    const pending = this.pendingRequests.get(requestId);
    if (this.continuingRequests.has(requestId)) {
      return "failed";
    }
    if (!pending) {
      this.emitError(`Request ${requestId} is no longer paused.`);
      return "failed";
    }

    const { request } = pending;
    const generation = this.sessionGeneration;

    try {
      this.continuingRequests.set(requestId, generation);
      // Send only what the user changed. Anything left alone stays exactly as
      // Chrome holds it: header order and casing, and every body byte, including
      // multipart file parts and binary data that CDP may not expose as text.
      let editedHeaders: HeaderDraft[] | null = null;
      if (headerText !== undefined && headerText !== request.headerText) {
        const parsed = parseHeaderText(headerText);
        if (!sameHeaders(parsed, request.headers)) {
          editedHeaders = parsed;
        }
      }
      const bodyEdited = bodyText !== undefined && isBodyEdited(bodyText, request.body);
      if (bodyEdited && !request.body.editable) {
        this.emitError("This body is inspect-only and can only be sent unchanged. Header edits are still sent.");
        return "failed";
      }
      if (editedHeaders && !request.headers.length) {
        this.emitError("This request has no header preview, so it is inspect-only and can only continue unchanged.");
        return "failed";
      }

      const overrides: { headers?: HeaderDraft[]; postData?: string } = {};
      if (editedHeaders || bodyEdited) {
        const input: ContinueBuildInput = {
          requestId,
          headers: editedHeaders ?? request.headers,
          body: {
            ...request.body,
            text: bodyEdited ? restoreOriginalNewlines(bodyText ?? "", request.body.text) : request.body.text,
          },
        };
        const command = this.deps.wasm.buildContinuePayload(input);
        if (editedHeaders) {
          overrides.headers = command.headers;
        }
        if (bodyEdited) {
          overrides.postData = command.postDataBase64 ?? "";
        }
      }
      await this.deps.debuggerApi.sendCommand(pending.session, "Fetch.continueRequest", {
        requestId,
        ...overrides,
      });
      if (generation !== this.sessionGeneration) {
        return "failed";
      }
      this.pendingRequests.delete(requestId);
      return "continued";
    } catch (error) {
      if (isInvalidInterception(error)) {
        // Chrome no longer holds this request: the page cancelled it first.
        return generation === this.sessionGeneration ? "cancelled" : "failed";
      }
      this.emitError(toErrorMessage(error));
      return "failed";
    } finally {
      if (this.continuingRequests.get(requestId) === generation) {
        this.continuingRequests.delete(requestId);
      }
    }
  }

  private describePausedRequest(paused: PausedRequestEvent, capture: BodyCapture, receivedAtMs: number): RequestRecord {
    const metadata = {
      id: paused.requestId,
      networkId: paused.networkId ?? null,
      url: paused.request.url,
      method: paused.request.method,
      resourceType: this.displayedResourceType(paused),
    };
    let request: RequestRecord;
    try {
      request = this.deps.wasm.normalizeRequest({
        ...metadata,
        headers: Object.entries(paused.request.headers ?? {}).map(([name, value]) => ({
          name,
          value: String(value),
        })),
        postData: capture.text,
        timestampMs: receivedAtMs,
      });
    } catch {
      // Chrome still holds the original bytes. Keep its request ID actionable even without a preview.
      return {
        ...metadata,
        origin: getOrigin(metadata.url),
        createdAtMs: receivedAtMs,
        headers: [],
        headerText: "",
        body: {
          kind: "empty",
          text: "",
          editable: false,
          captureStatus: "unavailable",
          encoding: null,
          reason: null,
          contentType: null,
        },
      };
    }

    request.body.captureStatus = capture.status;
    if (capture.status !== "complete") {
      request.body.editable = false;
      request.body.reason = capture.status === "truncated"
        ? "Body capture is truncated, so the body is inspect-only."
        : request.body.reason ?? "Body capture is unavailable, so the body is inspect-only.";
    } else if (capture.fidelity === "binary" && request.body.editable) {
      // Chrome's text preview has already dropped the bytes that are not valid
      // UTF-8. Sending that text back would corrupt the body.
      request.body.kind = "binary";
      request.body.editable = false;
      request.body.reason = "This body is not valid UTF-8 text, so it is shown as binary and is inspect-only.";
    } else if (capture.fidelity === "unverified" && request.body.editable) {
      request.body.editable = false;
      request.body.reason = "Chrome did not expose this body's exact bytes, so the body is inspect-only.";
    }
    return request;
  }

  private async resolvePostData(
    session: DebuggerTarget,
    paused: PausedRequestEvent,
  ): Promise<BodyCapture> {
    const { request } = paused;
    // Chrome sets hasPostData only on a request that carries a body. A bodyless
    // DELETE, POST or GET arrives without the flag and without postData.
    if (!request.postData && request.hasPostData !== true) {
      return { text: "", status: "complete" };
    }

    const contentLengthText = Object.entries(request.headers)
      .find(([name]) => name.toLowerCase() === "content-length")?.[1];
    const contentLength = contentLengthText === undefined ? null : Number(contentLengthText);
    let text = typeof request.postData === "string" ? request.postData : undefined;
    // Chrome's postData text silently drops bytes that are not valid UTF-8, so
    // only the exact bytes can show whether that text is safe to offer for editing.
    let bytes = readPostDataEntries(request.postDataEntries);
    let exactText = false;
    if ((bytes === null || bytes === "incomplete") && paused.networkId) {
      // This lookup leaves file contents out, so it can only vouch for a body
      // when the paused event carried no byte entries at all.
      const entriesMissing = bytes === null;
      try {
        const response = (await this.deps.debuggerApi.sendCommand(
          session, "Network.getRequestPostData", { requestId: paused.networkId },
        )) as { postData?: string; base64Encoded?: boolean } | undefined;
        if (typeof response?.postData === "string") {
          if (response.base64Encoded !== true) {
            text = response.postData;
            exactText = entriesMissing && response.base64Encoded === false;
          } else if (entriesMissing) {
            // Chrome answers in base64 when the body is not valid UTF-8.
            bytes = decodeBase64(response.postData);
          }
        }
      } catch {
        // Missing capture must not be interpreted as an editable empty body.
      }
    }

    let fidelity: BodyCapture["fidelity"];
    if (bytes instanceof Uint8Array) {
      const decoded = decodeUtf8(bytes);
      if (decoded === null) {
        fidelity = "binary";
        text ??= "";
      } else {
        text = decoded;
        exactText = true;
      }
    } else if (!exactText) {
      fidelity = "unverified";
    }
    if (typeof text !== "string") {
      return { text: null, status: "unavailable" };
    }

    const byteLength = bytes instanceof Uint8Array ? bytes.length : new TextEncoder().encode(text).length;
    if (bytes === "oversized" || byteLength > MAX_BODY_PREVIEW_BYTES) {
      return { text: text.slice(0, MAX_BODY_PREVIEW_BYTES / 4), status: "truncated" };
    }
    if (contentLength !== null && Number.isFinite(contentLength) && contentLength > byteLength) {
      return { text, status: text.length ? "truncated" : "unavailable" };
    }
    if (text === "" && request.hasPostData === true && contentLength !== 0 && !(bytes instanceof Uint8Array)) {
      // A body exists but none of it could be read. That is not an empty body.
      return { text: null, status: "unavailable" };
    }
    return { text, status: "complete", ...(fidelity ? { fidelity } : {}) };
  }

  /** Network events that can mean the page has abandoned requests Stoplight still holds. */
  private async onPageNetworkEvent(session: DebuggerTarget, method: string, params: unknown): Promise<void> {
    const networkId = (params as { requestId?: unknown } | null)?.requestId;
    if (typeof networkId !== "string") {
      return;
    }
    if (method === "Network.requestWillBeSent") {
      const type = (params as { type?: unknown }).type;
      if (type === "Document") {
        this.documentLoads.add(networkId);
        await this.endReloadLoop(session, params);
      } else if (type === "Fetch") {
        this.fetchCalls.add(networkId);
        if (this.fetchCalls.size > MAX_TRACKED_FETCH_CALLS) {
          this.fetchCalls.delete(this.fetchCalls.values().next().value as string);
        }
        // Chrome does not always report the request before it is held.
        if (this.state.queue.some((request) => request.networkId === networkId && request.resourceType === "XHR")) {
          await this.transition({
            type: "setResourceType",
            networkId,
            resourceType: "Fetch",
            timestampMs: this.now(),
          });
        }
      }
      return;
    }
    // A reload or navigation replaces the page that made the held requests.
    // Chrome does not always report those requests as failed, so they are
    // re-checked while the new page loads.
    const finished = method === "Network.loadingFailed" || method === "Network.loadingFinished";
    if (finished) {
      this.fetchCalls.delete(networkId);
    }
    if (this.documentLoads.has(networkId) && (finished || method === "Network.responseReceived")) {
      this.recheckHeldUntilMs = this.now() + CANCELLED_REQUEST_RECHECK_MS;
      if (finished) {
        this.documentLoads.delete(networkId);
      }
    }
    if (!finished) {
      return;
    }
    const isHeld = () => Array.from(this.pendingRequests.values()).some(({ request }) => request.networkId === networkId);
    const failed = method === "Network.loadingFailed";
    if (failed) {
      // The page may have cancelled a request that is still on its way into the queue.
      await this.pauseQueue;
    }
    if ((failed && isHeld()) || (this.pendingRequests.size && this.now() <= this.recheckHeldUntilMs)) {
      await this.discardCancelledRequests();
    }
    if (failed) {
      // Chrome can report a cancelled request before it lets it go, and even before it reports it as held.
      setTimeout(() => {
        if (isHeld()) {
          void this.discardCancelledRequests();
        }
      }, CANCELLED_REQUEST_RECHECK_MS);
    }
  }

  private discardCancelledRequests(): Promise<void> {
    // One check at a time, and at most one more waiting behind it.
    if (this.heldRequestCheckQueued) {
      return this.heldRequestCheck;
    }
    this.heldRequestCheckQueued = true;
    this.heldRequestCheck = this.heldRequestCheck.then(async () => {
      this.heldRequestCheckQueued = false;
      const generation = this.sessionGeneration;
      const cancelled: string[] = [];
      for (const [requestId, pending] of Array.from(this.pendingRequests)) {
        const stillHeld = await this.isStillHeld(pending.session, requestId);
        if (generation !== this.sessionGeneration) {
          return;
        }
        if (!stillHeld && this.pendingRequests.has(requestId) && !this.continuingRequests.has(requestId)) {
          cancelled.push(requestId);
        }
      }
      await this.discardRequests(cancelled);
    }).catch(() => undefined);
    return this.heldRequestCheck;
  }

  private async isStillHeld(session: DebuggerTarget, requestId: string): Promise<boolean> {
    try {
      // A request paused before it is sent has no response yet, so Chrome
      // refuses this read either way and changes nothing. Only its error differs:
      // "Invalid InterceptionId" means the page already cancelled the request.
      // Network.loadingFailed alone cannot tell, because Chrome also reports it
      // for a keepalive request that outlives its page and can still be sent.
      await this.deps.debuggerApi.sendCommand(session, "Fetch.getResponseBody", { requestId });
      return true;
    } catch (error) {
      return !isInvalidInterception(error);
    }
  }

  /** Drops requests the page cancelled. They were never sent, so they do not count as forwarded. */
  private async discardRequests(requestIds: string[]): Promise<void> {
    if (!requestIds.length) {
      return;
    }
    for (const requestId of requestIds) {
      this.pendingRequests.delete(requestId);
    }
    await this.transition({
      type: "discardRequests",
      requestIds,
      timestampMs: this.now(),
    });
  }

  /**
   * Requests on a page controlled by a service worker are answered by the worker
   * before they reach the point where Fetch.requestPaused fires. Bypassing the
   * worker, as DevTools' "Bypass for network" does, sends them to the network
   * where they can be held. Chrome drops the override when the debugger detaches.
   */
  private async bypassServiceWorker(session: DebuggerTarget): Promise<boolean> {
    try {
      await this.deps.debuggerApi.sendCommand(session, "Network.setBypassServiceWorker", { bypass: true });
      return true;
    } catch {
      this.markUnavailable("serviceWorkerBypass");
      return false;
    }
  }

  /**
   * Mock Service Worker reloads a page until its service worker controls it. While
   * Stoplight skips the worker that never happens, and the page reloads without end.
   * So a page that keeps reloading by itself gets its worker back until the next Arm.
   * Chrome names a script for such a load. It names none for a reload by hand, and a load
   * after a click has a user gesture: both start the count again. So does another address,
   * as in a sign-in. An address of another origin is never kept.
   */
  private async endReloadLoop(session: DebuggerTarget, params: unknown): Promise<void> {
    const load = params as {
      frameId?: unknown;
      request?: { url?: string };
      initiator?: { type?: unknown };
      hasUserGesture?: unknown;
      redirectResponse?: unknown;
    };
    // A frame with a session of its own has its own switch, and the panel speaks of the
    // page's. A redirect is still the same load.
    if (session.sessionId || load.redirectResponse) {
      return;
    }
    const now = this.now();
    for (const [frame, { atMs }] of this.ownLoads) {
      if (now - atMs > RELOAD_LOOP_GAP_MS) this.ownLoads.delete(frame);
    }
    const frame = String(load.frameId);
    const url = load.request?.url ?? "";
    if (load.initiator?.type !== "script" || load.hasUserGesture === true
      || httpOrigin(url) !== allowlistSiteOrigin(this.state)) {
      this.ownLoads.delete(frame);
      return;
    }
    const last = this.ownLoads.get(frame);
    const count = last?.url === url ? last.count + 1 : 1;
    this.ownLoads.set(frame, { url, count, atMs: now });
    if (count !== RELOAD_LOOP_LENGTH) {
      return;
    }
    const generation = this.sessionGeneration;
    try {
      await this.deps.debuggerApi.sendCommand(session, "Network.setBypassServiceWorker", { bypass: false });
      if (generation === this.sessionGeneration) {
        this.interceptionNotice = { ...this.interceptionNotice, serviceWorkerBypassed: false };
        this.markUnavailable("reloadLoop");
      }
    } catch {
      // The frame is gone, or Chrome never let Stoplight skip the worker.
    }
  }

  /** Cross-site frames run in their own process, with their own Fetch domain. */
  private async autoAttachChildren(session: DebuggerTarget): Promise<void> {
    if (!this.childSessionsSupported) {
      this.markUnavailable("childFrames");
      return;
    }
    try {
      await this.deps.debuggerApi.sendCommand(session, "Target.setAutoAttach", AUTO_ATTACH_PARAMS);
    } catch {
      this.markUnavailable("childFrames");
    }
  }

  private async onChildAttached(source: chrome.debugger.Debuggee, event: AttachedToTargetEvent): Promise<void> {
    if (!this.childSessionsSupported || typeof event?.sessionId !== "string") {
      return;
    }
    const child: DebuggerTarget = { tabId: source.tabId ?? 0, sessionId: event.sessionId };
    const generation = this.sessionGeneration;
    const settingUp = ["attached", "arming"].includes(this.state.debuggerStatus);
    try {
      // Dedicated workers are already covered by their frame's Fetch domain.
      // Only a frame gets its own interception, and the same set-up for its children.
      if (settingUp && event.targetInfo?.type === "iframe") {
        await this.deps.debuggerApi.sendCommand(child, "Network.enable", {
          maxPostDataSize: MAX_BODY_PREVIEW_BYTES,
        });
        await this.bypassServiceWorker(child);
        await this.deps.debuggerApi.sendCommand(child, "Fetch.enable", { patterns: FETCH_PATTERNS });
        if (generation === this.sessionGeneration) this.holdingSessions.add(event.sessionId);
        await this.deps.debuggerApi.sendCommand(child, "Target.setAutoAttach", AUTO_ATTACH_PARAMS);
      }
    } catch {
      if (generation === this.sessionGeneration) {
        this.markUnavailable("childFrames");
      }
    } finally {
      if (event.waitingForDebugger) {
        // Never leave a frame or worker frozen, whatever happened above.
        await this.deps.debuggerApi.sendCommand(child, "Runtime.runIfWaitingForDebugger").catch(() => undefined);
      }
    }
  }

  /** A frame that goes away takes the requests it was holding with it. */
  private async onChildDetached(source: chrome.debugger.Debuggee, event: { sessionId?: string }): Promise<void> {
    if (typeof event?.sessionId !== "string") {
      return;
    }
    this.holdingSessions.delete(event.sessionId);
    this.endedSessions.add(event.sessionId);
    const prefix = `${event.sessionId}|`;
    for (const key of Array.from(this.watchedRequests.keys())) {
      if (key.startsWith(prefix)) this.watchedRequests.delete(key);
    }
    for (const key of Array.from(this.pausedCalls.keys())) {
      if (key.startsWith(prefix)) this.pausedCalls.delete(key);
    }
    const orphaned = Array.from(this.pendingRequests)
      .filter(([requestId, pending]) => pending.session.tabId === source.tabId
        && pending.session.sessionId === event.sessionId
        && !this.continuingRequests.has(requestId))
      .map(([requestId]) => requestId);
    await this.discardRequests(orphaned);
  }

  /**
   * Notices allowlisted Fetch/XHR traffic that went out without ever being
   * paused, so the panel can say so instead of looking like nothing happened.
   */
  private trackUnheldTraffic(session: DebuggerTarget, method: string, params: unknown): void {
    const event = params as {
      requestId?: unknown;
      type?: unknown;
      request?: { url?: unknown; method?: unknown };
      redirectHasExtraInfo?: unknown;
      redirectResponse?: { fromServiceWorker?: unknown };
      response?: { fromServiceWorker?: unknown };
    } | null;
    if (typeof event?.requestId !== "string") {
      return;
    }
    const key = networkKey(session, event.requestId);
    if (method === "Network.requestWillBeSentExtraInfo") {
      // Chrome sends this when a request goes out (118 also when it switches one to
      // https itself), and a held one is paused before that. Only the id is read.
      // While a paused call still waits for its announcement, it can be the one going out.
      if (!this.pausedCalls.has(key)) this.reportIfUnheld(key);
      return;
    }
    if (method === "Network.requestWillBeSent") {
      const url = typeof event.request?.url === "string" ? event.request.url : "";
      const origin = /^https?:/i.test(url) ? getOrigin(url) : null;
      const requestMethod = typeof event.request?.method === "string" ? event.request.method : "GET";
      const allowlisted = origin !== null && this.state.originAllowlist.includes(origin);
      if (event.redirectResponse) {
        // Another extension redirects a request before it is sent. It counts only when
        // it goes on to a website off the allowlist: nothing else would show that it left.
        const redirectedUnsent = event.redirectHasExtraInfo === false && event.redirectResponse.fromServiceWorker !== true;
        if (!redirectedUnsent || (origin && !allowlisted)) this.reportIfUnheld(key, event.redirectResponse);
      }
      const held = this.takePausedCall(key, `${requestMethod} ${url}`);
      // A read let through on purpose is not watched, whichever event Chrome sends first.
      if ((event.type === "Fetch" || event.type === "XHR") && allowlisted
        && this.holdsMethod(requestMethod) && this.holdsSession(session)
        && this.watchedRequests.size < MAX_TRACKED_REQUESTS) {
        this.watchedRequests.set(key, { method: requestMethod, url, held });
      } else {
        this.watchedRequests.delete(key);
      }
      return;
    }
    if (method === "Network.responseReceived") {
      this.reportIfUnheld(key, event.response);
      this.watchedRequests.delete(key);
      this.pausedCalls.delete(key);
      return;
    }
    if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      this.watchedRequests.delete(key);
      this.pausedCalls.delete(key);
    }
  }

  /** Whether Chrome paused this call before it announced it. Each pause counts for one call. */
  private takePausedCall(key: string, call: string): boolean {
    const calls = this.pausedCalls.get(key) ?? [];
    const index = calls.indexOf(call);
    if (index < 0) return false;
    calls.splice(index, 1);
    if (!calls.length) this.pausedCalls.delete(key);
    return true;
  }

  private reportIfUnheld(key: string, response?: { fromServiceWorker?: unknown }): void {
    const watched = this.watchedRequests.get(key);
    if (!watched || watched.held) {
      return;
    }
    // Its response must not count it again.
    this.watchedRequests.delete(key);
    this.interceptionNotice = {
      ...this.interceptionNotice,
      unheldCount: this.interceptionNotice.unheldCount + 1,
      lastUnheld: {
        method: watched.method,
        url: watched.url,
        reason: response?.fromServiceWorker === true ? "serviceWorker" : "notIntercepted",
      },
    };
    this.emitInterceptionNotice();
  }

  private holdsSession(session: DebuggerTarget): boolean {
    return this.holdingSessions.has(session.sessionId ?? "");
  }

  /**
   * Reads (GET, HEAD) are held only while "Also hold reads" is on. Chrome's Fetch
   * patterns cannot filter by method, so Chrome still pauses a read and Stoplight
   * continues it at once, unchanged. A CORS preflight (OPTIONS) is always held.
   */
  private holdsMethod(method: string): boolean {
    return this.preferences.holdReads === true || (method !== "GET" && method !== "HEAD");
  }

  private markUnavailable(kind: InterceptionNotice["unavailable"][number]): void {
    if (this.interceptionNotice.unavailable.includes(kind)) {
      return;
    }
    this.interceptionNotice = {
      ...this.interceptionNotice,
      unavailable: [...this.interceptionNotice.unavailable, kind],
    };
    this.emitInterceptionNotice();
  }

  private resetInterceptionNotice(): void {
    this.watchedRequests.clear();
    this.pausedCalls.clear();
    this.holdingSessions.clear();
    this.endedSessions.clear();
    this.interceptionNotice = EMPTY_INTERCEPTION_NOTICE;
    this.emitInterceptionNotice();
  }

  private emitInterceptionNotice(): void {
    for (const subscriber of this.subscribers) {
      subscriber({ type: "interception", notice: this.interceptionNotice });
    }
  }

  /**
   * Chrome's Fetch domain reports fetch() calls as "XHR". The Network domain
   * reports the real type, usually before the request is held. When it comes
   * later, onPageNetworkEvent relabels the queued request.
   */
  private displayedResourceType(paused: PausedRequestEvent): string {
    const resourceType = paused.resourceType ?? "Other";
    if (resourceType === "XHR" && paused.networkId && this.fetchCalls.has(paused.networkId)) {
      return "Fetch";
    }
    return resourceType;
  }

  private shouldPause(paused: PausedRequestEvent): boolean {
    const resourceType = paused.resourceType ?? "Other";
    if (resourceType !== "Fetch" && resourceType !== "XHR") {
      return false;
    }

    const origin = getOrigin(paused.request.url);
    if (!origin) {
      return false;
    }

    return this.state.originAllowlist.includes(origin) && this.holdsMethod(paused.request.method);
  }

  private toSession(source: chrome.debugger.Debuggee): DebuggerTarget {
    const sourceWithSession = source as chrome.debugger.Debuggee & { sessionId?: string };
    return {
      tabId: source.tabId ?? 0,
      ...(typeof sourceWithSession.sessionId === "string"
        ? { sessionId: sourceWithSession.sessionId }
        : {}),
    };
  }

  private async resolveCurrentArmTarget(refreshGeneration?: number): Promise<ResolvedArmTarget> {
    const [activeTab] = await this.deps.tabsApi.query({
      active: true,
      lastFocusedWindow: true,
    });
    const activeSnapshot = this.snapshotArmTarget(activeTab, "activeTab");
    // A closed panel or newer refresh no longer needs a fallback tab query.
    if (refreshGeneration !== undefined && refreshGeneration !== this.targetRefreshGeneration) {
      return { snapshot: activeSnapshot, tab: null };
    }

    if (activeSnapshot.status === "ready") {
      return { snapshot: activeSnapshot, tab: activeTab };
    }

    if (isStoplightPanelUrl(activeSnapshot.tabUrl) && this.state.armTarget.status === "ready") {
      const tabs = await this.deps.tabsApi.query({ lastFocusedWindow: true });
      const retainedTab = tabs.find((tab) => tab.id === this.state.armTarget.tabId);
      const retainedSnapshot = this.snapshotArmTarget(retainedTab, "retainedTab");
      return {
        snapshot: {
          ...retainedSnapshot,
          reason:
            retainedSnapshot.status === "ready"
              ? "Stoplight panel is active. The shown website tab will be armed; review it before continuing."
              : retainedSnapshot.reason,
          source: "retainedTab",
          updatedAtMs: this.now(),
        },
        tab: retainedTab ?? null,
      };
    }

    if (isStoplightPanelUrl(activeSnapshot.tabUrl)) {
      const fallback = await this.resolveOnlyWebsiteTabTarget();
      if (fallback) {
        return fallback;
      }
    }

    return { snapshot: activeSnapshot, tab: null };
  }

  private async resolveOnlyWebsiteTabTarget(): Promise<ResolvedArmTarget | null> {
    const tabs = await this.deps.tabsApi.query({
      lastFocusedWindow: true,
    });
    const supportedTargets: Array<{ tab: ArmableTab; snapshot: ArmTargetSnapshot }> = [];

    for (const tab of tabs) {
      if (isStoplightPanelUrl(tab.url)) {
        continue;
      }

      const snapshot = this.snapshotArmTarget(tab, "onlyWebsiteTab");
      if (snapshot.status === "ready") {
        supportedTargets.push({ tab, snapshot });
        continue;
      }

    }

    if (supportedTargets.length !== 1) {
      return null;
    }

    const [{ tab, snapshot }] = supportedTargets;
    return {
      tab,
      snapshot: {
        ...snapshot,
        reason:
          "Stoplight panel is active. This is the only supported website tab in the focused window.",
      },
    };
  }

  private snapshotArmTarget(
    tab: ArmableTab | undefined,
    source: "activeTab" | "onlyWebsiteTab" | "retainedTab",
  ): ArmTargetSnapshot {
    const timestampMs = this.now();
    if (!tab?.id) {
      return {
        tabId: null,
        tabUrl: null,
        tabTitle: null,
        origin: null,
        status: "none",
        reason: "No active tab is available to arm.",
        source: null,
        updatedAtMs: timestampMs,
      };
    }

    const url = tab.url ?? null;
    const title = tab.title ?? null;

    if (isStoplightPanelUrl(url)) {
      return {
        tabId: tab.id,
        tabUrl: url,
        tabTitle: title,
        origin: getOrigin(url),
        status: "unsupported",
        reason:
          "Stoplight panel cannot be armed. Select the website tab you want to inspect, then arm Stoplight.",
        source,
        updatedAtMs: timestampMs,
      };
    }

    if (!url && source !== "activeTab") {
      return {
        tabId: tab.id,
        tabUrl: null,
        tabTitle: title,
        origin: null,
        status: "unsupported",
        reason: "Chrome did not expose this background tab URL, so Stoplight cannot confirm it is safe to arm.",
        source,
        updatedAtMs: timestampMs,
      };
    }

    if (!url) {
      return {
        tabId: tab.id,
        tabUrl: null,
        tabTitle: title,
        origin: null,
        status: "ready",
        reason: "Ready to arm this active tab. Chrome will expose its URL after attach.",
        source,
        updatedAtMs: timestampMs,
      };
    }

    if (!isSupportedTargetUrl(url)) {
      return {
        tabId: tab.id,
        tabUrl: url,
        tabTitle: title,
        origin: getOrigin(url),
        status: "unsupported",
        reason: "Only http:// and https:// tabs can be armed for request interception.",
        source,
        updatedAtMs: timestampMs,
      };
    }

    return {
      tabId: tab.id,
      tabUrl: url,
      tabTitle: title,
      origin: getOrigin(url),
      status: "ready",
      reason: "Ready to arm this website tab.",
      source,
      updatedAtMs: timestampMs,
    };
  }

  // Reads the address again from the browser once the debugger is attached. Nothing
  // runs in the page, so the answer matches what the panel showed (text fragments
  // included) and does not wait for the page.
  private async resolveTabMetadata(session: DebuggerTarget): Promise<{
    url: string | null;
    title: string | null;
    origin: string | null;
  }> {
    const liveTab = await this.deps.tabsApi.get(session.tabId);
    const url = liveTab?.url ?? null;

    return {
      url,
      title: liveTab?.title ?? null,
      origin: getOrigin(url),
    };
  }

  private async safeDetach(tabId: number): Promise<boolean> {
    try {
      await this.deps.debuggerApi.detach({ tabId });
      return true;
    } catch (error) {
      return isAlreadyDetached(error);
    }
  }

  private async resumeRequest(session: DebuggerTarget, requestId: string): Promise<void> {
    try {
      await this.deps.debuggerApi.sendCommand(session, "Fetch.continueRequest", {
        requestId,
      });
    } catch {
      // Swallow auto-continue failures; the detach path will surface fatal issues separately.
    }
  }

  private async transition(event: SessionEvent): Promise<void> {
    this.state = this.deps.wasm.reduceSessionEvent(this.state, event);
    if (event.type === "updateArmTarget" || event.type === "debuggerDetached") {
      this.showAllowlistForShownSite();
    }
    this.emitState();
    try {
      await this.persistState();
    } catch (error) {
      this.emitError(`Could not save session state: ${toErrorMessage(error)}. The visible session is still active in memory; use Detach before closing if interception is active.`);
    }
  }

  /**
   * With no session active, the allowlist on screen is the one arming the shown
   * site would use, not the list left over from the last session on another site.
   */
  private showAllowlistForShownSite(): void {
    if (this.state.debuggerStatus !== "idle" && this.state.debuggerStatus !== "detached") {
      return;
    }
    const site = allowlistSiteOrigin(this.state);
    if (!site) {
      return;
    }
    const stored = this.preferences.allowlistsByOrigin[site];
    const originAllowlist = stored?.length ? stored : [site];
    const shown = this.state.originAllowlist;
    if (originAllowlist.length === shown.length && originAllowlist.every((origin, index) => origin === shown[index])) {
      return;
    }
    this.state = this.deps.wasm.reduceSessionEvent(this.state, {
      type: "updateAllowlist",
      originAllowlist,
      timestampMs: this.now(),
    });
  }

  /**
   * Stores only what a restarted worker needs to clean up: the session status,
   * the tab it was attached to and whether requests were held. Captured URLs,
   * headers and bodies stay in memory, because a restart always detaches and
   * drops the queue. A write happens only when that summary changes, so a busy
   * queue does not copy every held request into storage on each event.
   */
  private async persistState(): Promise<void> {
    const { queue, updatedAtMs: _updatedAtMs, ...rest } = this.state;
    const summary: StoredSessionState = { ...rest, holdingRequests: queue.length > 0 };
    const serialized = JSON.stringify(summary);
    if (serialized === this.persistedSnapshot) {
      return;
    }
    this.persistedSnapshot = serialized;
    const snapshot: StoredSessionState = { ...summary, updatedAtMs: this.state.updatedAtMs };
    // Serialize writes so a slow older snapshot cannot overwrite a newer one.
    const write = this.stateWrite.catch(() => undefined).then(() =>
      this.deps.sessionStorage.set({ [SESSION_STORAGE_KEY]: snapshot }),
    );
    this.stateWrite = write;
    try {
      await write;
    } catch (error) {
      // Let the next change retry the write.
      this.persistedSnapshot = null;
      throw error;
    }
  }

  /**
   * Saves one write at a time, so none saves over another. A change applies only once
   * it is saved. The lists of sites it does not name stay as they are.
   */
  private async persistPreferences(change: Partial<StoplightPreferences>): Promise<void> {
    const write = this.preferencesWrite.catch(() => undefined).then(async () => {
      const preferences = {
        ...this.preferences,
        ...change,
        allowlistsByOrigin: { ...this.preferences.allowlistsByOrigin, ...change.allowlistsByOrigin },
      };
      await this.deps.localStorage.set({ [PREFERENCES_STORAGE_KEY]: preferences });
      this.preferences = preferences;
    });
    this.preferencesWrite = write;
    await write;
  }

  private emitState(): void {
    for (const subscriber of this.subscribers) {
      subscriber({ type: "state", state: this.state });
    }
  }

  private emitError(message: string): void {
    for (const subscriber of this.subscribers) {
      subscriber({ type: "error", message });
    }
  }

  private now(): number {
    return this.deps.clock?.() ?? Date.now();
  }
}

function networkKey(session: DebuggerTarget, networkId: string): string {
  return `${session.sessionId ?? ""}|${networkId}`;
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return typeof error === "string" ? error : "Unknown error";
}

function isInvalidInterception(error: unknown): boolean {
  return /invalid interceptionid/i.test(toErrorMessage(error));
}

/**
 * The exact body bytes from Fetch.requestPaused. Returns null when the event
 * carried no entries, "incomplete" when some entries have no bytes (file-backed
 * parts and streams) and "oversized" when the bytes exceed the preview limit.
 */
function readPostDataEntries(
  entries: Array<{ bytes?: string }> | undefined,
): Uint8Array | "oversized" | "incomplete" | null {
  if (!Array.isArray(entries) || !entries.length) {
    return null;
  }
  let encodedLength = 0;
  for (const entry of entries) {
    if (typeof entry?.bytes !== "string") {
      return "incomplete";
    }
    encodedLength += entry.bytes.length;
  }
  if ((encodedLength / 4) * 3 > MAX_BODY_PREVIEW_BYTES + 3 * entries.length) {
    return "oversized";
  }

  const parts: Uint8Array[] = [];
  for (const entry of entries) {
    const part = decodeBase64(entry.bytes ?? "");
    if (!part) {
      return "incomplete";
    }
    parts.push(part);
  }
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function decodeBase64(value: string): Uint8Array | null {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

/** Strict UTF-8: returns null rather than replacing or dropping invalid bytes. */
function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

function isAlreadyDetached(error: unknown): boolean {
  return /not attached|no tab with given id|no target with given id/i.test(toErrorMessage(error));
}

function isStoplightPanelUrl(url: string | null | undefined): boolean {
  if (!url) {
    return false;
  }

  try {
    const parsed = new URL(url);
    return parsed.protocol === "chrome-extension:" && parsed.pathname.endsWith("/sidepanel.html");
  } catch {
    return false;
  }
}

function isSupportedTargetUrl(url: string | null | undefined): boolean {
  if (!url) {
    return false;
  }

  try {
    const protocol = new URL(url).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function draftDefaultsForRequest(request: RequestRecord): {
  headerText: string;
  bodyText: string;
} {
  return {
    headerText: request.headerText || headersToText(request.headers),
    bodyText: request.body.text,
  };
}
