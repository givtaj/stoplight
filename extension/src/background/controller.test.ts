import { readdirSync, readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NOTES_EXAMPLE_API, NOTES_EXAMPLE_PAGE } from "../shared/example";
import { EMPTY_SESSION_STATE, SESSION_STORAGE_KEY, PREFERENCES_STORAGE_KEY, type ContinueBuildInput, type InterceptionNotice, type SessionEvent, type SessionState, type StoplightPreferences } from "../shared/types";
import { allowlistSiteOrigin, getOrigin, headersToText } from "../shared/utils";
import type { StoplightWasmApi } from "../shared/wasm";
import { StoplightController, type ControllerDependencies } from "./controller";

function createMockWasm(): StoplightWasmApi {
  return {
    normalizeRequest(input) {
      return {
        id: input.id,
        networkId: input.networkId,
        origin: getOrigin(input.url),
        url: input.url,
        method: input.method.toUpperCase(),
        resourceType: input.resourceType,
        headers: input.headers,
        headerText: headersToText(input.headers),
        body: {
          kind: input.postData ? "json" : "empty",
          text: input.postData ?? "",
          editable: true,
          encoding: "utf-8",
          reason: null,
          contentType: input.headers.find((header) => header.name.toLowerCase() === "content-type")?.value ?? null,
        },
        createdAtMs: input.timestampMs,
      };
    },
    decodeBody(input) {
      return {
        kind: input.postData ? "json" : "empty",
        text: input.postData ?? "",
        editable: true,
        encoding: "utf-8",
        reason: null,
        contentType: input.contentType,
      };
    },
    buildContinuePayload(input: ContinueBuildInput) {
      return {
        requestId: input.requestId,
        headers: input.headers,
        postDataBase64: input.body.text ? Buffer.from(input.body.text).toString("base64") : null,
      };
    },
    computeDiff() {
      return {
        hasChanges: false,
        headersChanged: false,
        bodyChanged: false,
        changedHeaders: [],
        summary: "No changes",
      };
    },
    reduceSessionEvent(state: SessionState, event: SessionEvent) {
      switch (event.type) {
        case "updateArmTarget":
          return {
            ...state,
            armTarget: event.armTarget,
            updatedAtMs: event.timestampMs,
          };
        case "beginArmSession":
          return {
            ...EMPTY_SESSION_STATE,
            tabId: event.tabId,
            tabUrl: event.tabUrl,
            tabTitle: event.tabTitle,
            armTarget: state.armTarget,
            originAllowlist: [...event.originAllowlist],
            debuggerStatus: "arming",
            requestPhase: "arming",
            updatedAtMs: event.timestampMs,
          };
        case "armSession":
          return {
            ...state,
            debuggerStatus: "attached",
            requestPhase: "waiting",
            updatedAtMs: event.timestampMs,
          };
        case "updateAllowlist":
          return {
            ...state,
            originAllowlist: [...event.originAllowlist],
            updatedAtMs: event.timestampMs,
          };
        case "queueRequest":
          return {
            ...state,
            queue: [...state.queue.filter((request) => request.id !== event.request.id), event.request],
            requestPhase: "held",
            updatedAtMs: event.timestampMs,
          };
        case "continueRequest": {
          const previousQueueLength = state.queue.length;
          const queueAfterContinue = state.queue.filter((request) => request.id !== event.requestId);
          const removedCount = previousQueueLength - queueAfterContinue.length;
          return {
            ...state,
            queue: queueAfterContinue,
            requestPhase: queueAfterContinue.length ? "held" : "forwarded",
            lastForwardedAtMs: removedCount ? event.timestampMs : state.lastForwardedAtMs,
            forwardedRequestCount: state.forwardedRequestCount + removedCount,
            updatedAtMs: event.timestampMs,
          };
        }
        case "continueAll": {
          const previousQueueLength = state.queue.length;
          const queueAfterContinueAll = state.queue.filter((request) => !event.requestIds.includes(request.id));
          const removedCount = previousQueueLength - queueAfterContinueAll.length;
          return {
            ...state,
            queue: queueAfterContinueAll,
            requestPhase: queueAfterContinueAll.length ? "held" : "forwarded",
            lastForwardedAtMs: removedCount ? event.timestampMs : state.lastForwardedAtMs,
            forwardedRequestCount: state.forwardedRequestCount + removedCount,
            updatedAtMs: event.timestampMs,
          };
        }
        case "discardRequests": {
          const queueAfterDiscard = state.queue.filter((request) => !event.requestIds.includes(request.id));
          return {
            ...state,
            queue: queueAfterDiscard,
            requestPhase: !queueAfterDiscard.length && state.requestPhase === "held" ? "waiting" : state.requestPhase,
            updatedAtMs: event.timestampMs,
          };
        }
        case "setResourceType":
          return {
            ...state,
            queue: state.queue.map((request) => request.networkId === event.networkId ? { ...request, resourceType: event.resourceType } : request),
            updatedAtMs: event.timestampMs,
          };
        case "debuggerDetached":
          return {
            ...state,
            debuggerStatus: "detached",
            requestPhase: "detached",
            detachedReason: event.reason,
            queue: [],
            updatedAtMs: event.timestampMs,
          };
        case "debuggerError":
          return {
            ...state,
            debuggerStatus: "error",
            requestPhase: "error",
            lastError: event.message,
            updatedAtMs: event.timestampMs,
          };
        case "rehydrate":
          return event.state;
        case "reset":
          return {
            ...EMPTY_SESSION_STATE,
            updatedAtMs: event.timestampMs,
          };
      }
    },
  };
}

function createStorage(initial: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    async get(key?: string | string[] | Record<string, unknown> | null) {
      if (!key) {
        return Object.fromEntries(store.entries());
      }
      if (typeof key === "string") {
        return { [key]: store.get(key) };
      }
      if (Array.isArray(key)) {
        return Object.fromEntries(key.map((entry) => [entry, store.get(entry)]));
      }
      return Object.fromEntries(
        Object.keys(key).map((entry) => [entry, store.get(entry) ?? key[entry]]),
      );
    },
    async set(items: Record<string, unknown>) {
      for (const [key, value] of Object.entries(items)) {
        store.set(key, value);
      }
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

// Chrome sends the exact body bytes as base64 entries next to its text preview.
function byteEntries(body: string | number[]) {
  return [{ bytes: Buffer.from(body as string).toString("base64") }];
}

function pausedRequest(id: string, postData: string | undefined = "original") {
  return {
    requestId: id,
    networkId: `network-${id}`,
    resourceType: "Fetch",
    request: {
      url: `https://example.com/api/${id}`,
      method: "POST",
      headers: { "content-type": "text/plain" } as Record<string, string>,
      postData: postData as string | undefined,
      hasPostData: true,
      // Tests replace postData after creating the fixture, so derive the bytes from it.
      get postDataEntries(): Array<{ bytes?: string }> | undefined {
        return typeof this.postData === "string" ? byteEntries(this.postData) : undefined;
      },
    },
  };
}

// Requests are paused before they are sent, so Fetch.getResponseBody finds no reply to read.
const REQUEST_STAGE_ONLY = {
  patterns: [{ resourceType: "XHR", requestStage: "Request" }, { resourceType: "Fetch", requestStage: "Request" }],
};

describe("StoplightController", () => {
  const debuggerApi = {
    attach: vi.fn<ControllerDependencies["debuggerApi"]["attach"]>(
      async () => undefined,
    ),
    detach: vi.fn<ControllerDependencies["debuggerApi"]["detach"]>(
      async () => undefined,
    ),
    sendCommand: vi.fn<ControllerDependencies["debuggerApi"]["sendCommand"]>(
      async () => undefined,
    ),
  };
  const tabsApi = {
    get: vi.fn<ControllerDependencies["tabsApi"]["get"]>(),
    watchActiveTab: vi.fn<ControllerDependencies["tabsApi"]["watchActiveTab"]>(),
    query: vi.fn<ControllerDependencies["tabsApi"]["query"]>(async () => [
      {
        id: 12,
        url: "https://example.com/dashboard",
        title: "Dashboard",
      },
    ]),
  };

  beforeEach(() => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 Chrome/145.0.0.0 Safari/537.36" });
    tabsApi.get.mockReset();
    tabsApi.get.mockResolvedValue({ id: 12, url: "https://example.com/dashboard", title: "Dashboard" });
    tabsApi.watchActiveTab.mockReset();
    tabsApi.watchActiveTab.mockReturnValue(() => undefined);
    debuggerApi.attach.mockReset();
    debuggerApi.attach.mockResolvedValue(undefined);
    debuggerApi.detach.mockReset();
    debuggerApi.detach.mockResolvedValue(undefined);
    debuggerApi.sendCommand.mockReset();
    debuggerApi.sendCommand.mockResolvedValue(undefined);
    tabsApi.query.mockReset();
    tabsApi.query.mockResolvedValue([
      {
        id: 12,
        url: "https://example.com/dashboard",
        title: "Dashboard",
      },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function makeController(overrides: Partial<ControllerDependencies> = {}) {
    return new StoplightController({
      wasm: createMockWasm(), debuggerApi, tabsApi,
      sessionStorage: createStorage(), localStorage: createStorage(),
      ...overrides,
    });
  }

  it("watches tabs only while panels are connected and discards a closed panel's in-flight lookup", async () => {
    const stopWatching = vi.fn();
    tabsApi.watchActiveTab.mockReturnValue(stopWatching);
    const sessionStorage = createStorage();
    const controller = makeController({ sessionStorage });
    await controller.hydrate();
    expect(tabsApi.watchActiveTab).not.toHaveBeenCalled();
    const closeFirst = controller.subscribe(() => {});
    const closeSecond = controller.subscribe(() => {});
    expect(tabsApi.watchActiveTab).toHaveBeenCalledTimes(1);
    closeFirst();
    expect(stopWatching).not.toHaveBeenCalled();
    const delayed = deferred<Awaited<ReturnType<typeof tabsApi.query>>>();
    tabsApi.query.mockReturnValueOnce(delayed.promise);
    const refresh = controller.handleCommand({ type: "requestState" });
    closeSecond();
    expect(stopWatching).toHaveBeenCalledTimes(1);
    tabsApi.watchActiveTab.mock.calls[0][0]();
    expect(tabsApi.query).toHaveBeenCalledTimes(1);
    const closeNew = controller.subscribe(() => {});
    expect(tabsApi.watchActiveTab).toHaveBeenCalledTimes(2);
    await controller.handleCommand({ type: "requestState" });
    delayed.resolve([{ id: 99, url: "chrome-extension://abcdefghijklmnopabcdefghijklmnop/sidepanel.html" }]);
    await refresh;
    expect(tabsApi.query).toHaveBeenCalledTimes(2);
    expect(controller.getState().armTarget.tabId).toBe(12);
    expect((await sessionStorage.get(SESSION_STORAGE_KEY))[SESSION_STORAGE_KEY]).toMatchObject({ armTarget: { tabId: 12 } });
    closeNew();
    expect(stopWatching).toHaveBeenCalledTimes(2);
  });

  it("reads only the attached tab when the debugger omits its URL", async () => {
    const controller = makeController();
    await controller.armActiveTab();
    expect(tabsApi.get).toHaveBeenCalledExactlyOnceWith(12);
    expect(tabsApi.query).toHaveBeenCalledExactlyOnceWith({ active: true, lastFocusedWindow: true });
    expect(controller.getState().debuggerStatus).toBe("attached");
  });

  it("discards a pending tab-change result after the last panel closes", async () => {
    const storage = createStorage();
    const controller = makeController({ sessionStorage: storage });
    const close = controller.subscribe(() => {});
    const delayed = deferred<Awaited<ReturnType<typeof tabsApi.query>>>();
    tabsApi.query.mockReturnValueOnce(delayed.promise);
    tabsApi.watchActiveTab.mock.calls[0][0]();
    close();
    delayed.resolve([{ id: 44, url: "https://example.test/closed" }]);
    await delayed.promise;
    await Promise.resolve();
    expect(controller.getState().armTarget.tabId).toBeNull();
    expect(await storage.get(SESSION_STORAGE_KEY)).toEqual({});
  });

  it("detaches if the attached tab disappears before its URL can be validated", async () => {
    tabsApi.get.mockResolvedValue(undefined);
    const controller = makeController();
    await controller.armActiveTab();
    expect(debuggerApi.detach).toHaveBeenCalledExactlyOnceWith({ tabId: 12 });
    expect(debuggerApi.sendCommand.mock.calls.some(([, method]) => method === "Fetch.enable")).toBe(false);
  });

  it("rehydrates attached sessions into a detached state", async () => {
    const sessionStorage = createStorage({
      [SESSION_STORAGE_KEY]: {
        ...EMPTY_SESSION_STATE,
        tabId: 12,
        tabUrl: "https://example.com/dashboard",
        debuggerStatus: "attached",
      },
    });
    const localStorage = createStorage();
    const controller = new StoplightController({
      wasm: createMockWasm(),
      debuggerApi,
      tabsApi,
      sessionStorage,
      localStorage,
      clock: () => 100,
    });

    await controller.hydrate();

    expect(controller.getState().debuggerStatus).toBe("detached");
    expect(controller.getState().detachedReason).toContain("worker restarted");
  });

  it("arms the active tab with a stored allowlist", async () => {
    const preferences: StoplightPreferences = {
      allowlistsByOrigin: {
        "https://example.com": ["https://example.com", "https://api.example.com"],
      },
    };
    const controller = new StoplightController({
      wasm: createMockWasm(),
      debuggerApi,
      tabsApi,
      sessionStorage: createStorage(),
      localStorage: createStorage({
        [PREFERENCES_STORAGE_KEY]: preferences,
      }),
      clock: () => 200,
    });

    await controller.hydrate();
    await controller.armActiveTab();

    expect(debuggerApi.attach).toHaveBeenCalledWith({ tabId: 12 }, "1.3");
    expect(controller.getState().originAllowlist).toEqual([
      "https://example.com",
      "https://api.example.com",
    ]);
    expect(controller.getState().debuggerStatus).toBe("attached");
  });

  it("rejects the Stoplight panel as an arm target", async () => {
    tabsApi.query.mockResolvedValue([
      {
        id: 99,
        url: "chrome-extension://abcdefghijklmnopabcdefghijklmnop/sidepanel.html",
        title: "Stoplight",
      },
    ]);
    const errors: string[] = [];
    const controller = new StoplightController({
      wasm: createMockWasm(),
      debuggerApi,
      tabsApi,
      sessionStorage: createStorage(),
      localStorage: createStorage(),
      clock: () => 225,
    });
    controller.subscribe((event) => {
      if (event.type === "error") {
        errors.push(event.message);
      }
    });

    await controller.hydrate();
    await controller.armActiveTab();

    expect(debuggerApi.attach).not.toHaveBeenCalled();
    expect(controller.getState().debuggerStatus).toBe("idle");
    expect(errors.at(-1)).toContain("Stoplight panel");
  });

  it("rejects unsupported internal pages as arm targets", async () => {
    tabsApi.query.mockResolvedValue([
      {
        id: 88,
        url: "chrome://extensions/",
        title: "Extensions",
      },
    ]);
    const errors: string[] = [];
    const controller = new StoplightController({
      wasm: createMockWasm(),
      debuggerApi,
      tabsApi,
      sessionStorage: createStorage(),
      localStorage: createStorage(),
      clock: () => 226,
    });
    controller.subscribe((event) => {
      if (event.type === "error") {
        errors.push(event.message);
      }
    });

    await controller.hydrate();
    await controller.armActiveTab();

    expect(debuggerApi.attach).not.toHaveBeenCalled();
    expect(controller.getState().debuggerStatus).toBe("idle");
    expect(errors.at(-1)).toContain("Only http:// and https:// tabs");
  });

  it("does not silently arm a different active tab than the panel expected", async () => {
    tabsApi.query.mockResolvedValue([
      {
        id: 13,
        url: "https://other.example.com/dashboard",
        title: "Other Dashboard",
      },
    ]);
    const errors: string[] = [];
    const controller = new StoplightController({
      wasm: createMockWasm(),
      debuggerApi,
      tabsApi,
      sessionStorage: createStorage(),
      localStorage: createStorage(),
      clock: () => 227,
    });
    controller.subscribe((event) => {
      if (event.type === "error") {
        errors.push(event.message);
      }
    });

    await controller.hydrate();
    await controller.handleCommand({ type: "armActiveTab", expectedTabId: 12 } as never);

    expect(debuggerApi.attach).not.toHaveBeenCalled();
    expect(controller.getState().debuggerStatus).toBe("idle");
    expect(errors.at(-1)).toContain("Arm target changed");
  });

  it("arms the retained website target when the Stoplight panel is active", async () => {
    tabsApi.query
      .mockResolvedValueOnce([
        {
          id: 12,
          url: "https://example.com/dashboard",
          title: "Dashboard",
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 99,
          url: "chrome-extension://abcdefghijklmnopabcdefghijklmnop/sidepanel.html",
          title: "Stoplight",
        },
      ]);
    const controller = new StoplightController({
      wasm: createMockWasm(),
      debuggerApi,
      tabsApi,
      sessionStorage: createStorage(),
      localStorage: createStorage(),
      clock: () => 228,
    });

    await controller.hydrate();
    await controller.refreshArmTarget();
    expect(controller.getState().armTarget).toMatchObject({
      tabId: 12,
      status: "ready",
      source: "activeTab",
    });

    await controller.handleCommand({ type: "armActiveTab", expectedTabId: 12 });

    expect(debuggerApi.attach).toHaveBeenCalledWith({ tabId: 12 }, "1.3");
    expect(controller.getState().debuggerStatus).toBe("attached");
    expect(controller.getState().armTarget).toMatchObject({
      tabId: 12,
      status: "ready",
      source: "retainedTab",
    });
  });

  it("confirms an address Chrome had not listed yet from the browser after attach, never from the page", async () => {
    tabsApi.query.mockResolvedValue([
      {
        id: 12,
      },
    ]);

    const controller = new StoplightController({
      wasm: createMockWasm(),
      debuggerApi,
      tabsApi,
      sessionStorage: createStorage(),
      localStorage: createStorage(),
      clock: () => 250,
    });

    await controller.hydrate();
    await controller.armActiveTab();

    expect(debuggerApi.attach).toHaveBeenCalledWith({ tabId: 12 }, "1.3");
    expect(tabsApi.get).toHaveBeenCalledExactlyOnceWith(12);
    expect(debuggerApi.sendCommand.mock.calls.map(([, method]) => method)).toEqual(["Network.enable", "Network.setBypassServiceWorker", "Fetch.enable", "Target.setAutoAttach"]);
    expect(controller.getState()).toMatchObject({
      tabUrl: "https://example.com/dashboard",
      tabTitle: "Dashboard",
      originAllowlist: ["https://example.com"],
      debuggerStatus: "attached",
      requestPhase: "waiting",
    });
  });

  it("arms a page opened from a text-fragment link, whose own location hides the fragment", async () => {
    const tab = { id: 12, url: "https://example.com/help#:~:text=refund%20policy", title: "Help" };
    tabsApi.query.mockResolvedValue([tab]);
    tabsApi.get.mockResolvedValue(tab);
    // What the page itself reports: Chrome strips the text directive from location.href.
    debuggerApi.sendCommand.mockImplementation(async (_target, method) =>
      method === "Runtime.evaluate" ? { result: { value: "https://example.com/help" } } : undefined);
    const errors: string[] = [];
    const controller = makeController();
    controller.subscribe((event) => {
      if (event.type === "error") errors.push(event.message);
    });
    await controller.hydrate();

    await controller.armActiveTab(12, tab.url);

    expect(errors).toEqual([]);
    expect(debuggerApi.detach).not.toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({
      debuggerStatus: "attached",
      tabUrl: tab.url,
      originAllowlist: ["https://example.com"],
    });
  });

  it("does not need a script reply from the page to arm", async () => {
    // A page showing alert() answers no script until the dialog is closed.
    debuggerApi.sendCommand.mockImplementation((_target, method) =>
      method === "Runtime.evaluate" ? new Promise(() => {}) : Promise.resolve(undefined));
    const controller = makeController();
    await controller.hydrate();

    const outcome = await Promise.race([
      controller.armActiveTab(12, "https://example.com/dashboard").then(() => "armed"),
      new Promise<string>((resolve) => setTimeout(() => resolve("still waiting for the page"), 50)),
    ]);

    expect(outcome).toBe("armed");
    expect(controller.getState().debuggerStatus).toBe("attached");
  });

  it("queues paused requests and drains them in order", async () => {
    const controller = new StoplightController({
      wasm: createMockWasm(),
      debuggerApi,
      tabsApi,
      sessionStorage: createStorage(),
      localStorage: createStorage(),
      clock: () => 300,
    });

    await controller.hydrate();
    await controller.armActiveTab();
    await controller.updateAllowlist(["https://api.example.com"]);

    await controller.handleDebuggerEvent(
      { tabId: 12 },
      "Fetch.requestPaused",
      {
        requestId: "request-1",
        request: {
          url: "https://api.example.com/v1/items",
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          postData: "{\"first\":true}",
        },
        resourceType: "Fetch",
      },
    );
    await controller.handleDebuggerEvent(
      { tabId: 12 },
      "Fetch.requestPaused",
      {
        requestId: "request-2",
        request: {
          url: "https://api.example.com/v1/items/2",
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          postData: "{\"second\":true}",
        },
        resourceType: "Fetch",
      },
    );

    expect(controller.getState().queue.map((request) => request.id)).toEqual([
      "request-1",
      "request-2",
    ]);
    expect(controller.getState().requestPhase).toBe("held");

    debuggerApi.sendCommand.mockClear();
    await controller.continueAll();

    expect(controller.getState().queue).toEqual([]);
    expect(controller.getState().requestPhase).toBe("forwarded");
    expect(controller.getState().forwardedRequestCount).toBe(2);
    expect(debuggerApi.sendCommand.mock.calls).toEqual([
      [{ tabId: 12 }, "Fetch.continueRequest", { requestId: "request-1" }],
      [{ tabId: 12 }, "Fetch.continueRequest", { requestId: "request-2" }],
    ]);
  });

  it.each(["{\"status\":\"edited\"}", ""])("continues a paused request with edited headers and body %j", async (bodyText) => {
    const controller = new StoplightController({
      wasm: createMockWasm(),
      debuggerApi,
      tabsApi,
      sessionStorage: createStorage(),
      localStorage: createStorage(),
      clock: () => 350,
    });

    await controller.hydrate();
    await controller.armActiveTab();
    await controller.updateAllowlist(["https://api.example.com"]);
    await controller.handleDebuggerEvent(
      { tabId: 12 },
      "Fetch.requestPaused",
      {
        requestId: "request-1",
        request: {
          url: "https://api.example.com/v1/items",
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-stoplight": "original",
          },
          postData: "{\"status\":\"original\"}",
          hasPostData: true,
          postDataEntries: byteEntries("{\"status\":\"original\"}"),
        },
        resourceType: "Fetch",
      },
    );

    debuggerApi.sendCommand.mockClear();
    await controller.continueRequest(
      "request-1",
      "content-type: application/json\nx-stoplight: edited",
      bodyText,
    );

    expect(controller.getState().queue).toEqual([]);
    expect(controller.getState().requestPhase).toBe("forwarded");
    expect(controller.getState().forwardedRequestCount).toBe(1);
    expect(debuggerApi.sendCommand).toHaveBeenCalledExactlyOnceWith(
      { tabId: 12 },
      "Fetch.continueRequest",
      {
        requestId: "request-1",
        headers: [
          { name: "content-type", value: "application/json" },
          { name: "x-stoplight", value: "edited" },
        ],
        postData: Buffer.from(bodyText).toString("base64"),
      },
    );
  });

  it.each(["binary", "multipart"] as const)("rejects %s body edits and continues original bytes without overrides", async (kind) => {
    const wasm = createMockWasm();
    const normalizeRequest = wasm.normalizeRequest;
    wasm.normalizeRequest = (input) => {
      const request = normalizeRequest(input);
      request.body = { ...request.body, kind, editable: false };
      return request;
    };
    const buildPayload = vi.spyOn(wasm, "buildContinuePayload");
    const errors: string[] = [];
    const controller = new StoplightController({
      wasm,
      debuggerApi,
      tabsApi,
      sessionStorage: createStorage(),
      localStorage: createStorage(),
      clock: () => 360,
    });
    controller.subscribe((event) => {
      if (event.type === "error") {
        errors.push(event.message);
      }
    });

    await controller.hydrate();
    await controller.armActiveTab();
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", {
      requestId: "inspect-only",
      request: {
        url: "https://example.com/upload",
        method: "POST",
        headers: {
          "content-type": kind === "binary" ? "application/octet-stream" : "multipart/form-data; boundary=test",
        },
        // The original payload may be unavailable from CDP.
      },
      resourceType: "Fetch",
    });

    debuggerApi.sendCommand.mockClear();
    // Header-only edits of an inspect-only body are allowed now and are covered
    // by "sends only edited headers for an inspect-only body" below.
    await controller.continueRequest("inspect-only", undefined, "changed");
    await controller.continueRequest("inspect-only", "x-test: edited", "changed");
    await controller.continueRequest("inspect-only", controller.getState().queue[0].headerText, " ");

    expect(errors).toHaveLength(3);
    expect(errors.every((message) => message.includes("inspect-only"))).toBe(true);
    expect(debuggerApi.sendCommand).not.toHaveBeenCalled();
    expect(controller.getState().queue).toHaveLength(1);

    await controller.continueRequest("inspect-only");

    expect(buildPayload).not.toHaveBeenCalled();
    expect(debuggerApi.sendCommand).toHaveBeenCalledExactlyOnceWith(
      { tabId: 12 }, "Fetch.continueRequest", { requestId: "inspect-only" },
    );
    expect(controller.getState().queue).toEqual([]);
  });

  it("marks the session as detached on debugger disconnect", async () => {
    const controller = new StoplightController({
      wasm: createMockWasm(),
      debuggerApi,
      tabsApi,
      sessionStorage: createStorage(),
      localStorage: createStorage(),
      clock: () => 400,
    });

    await controller.hydrate();
    await controller.armActiveTab();
    await controller.handleDebuggerDetach({ tabId: 12 }, "canceled_by_user");

    expect(controller.getState().debuggerStatus).toBe("detached");
    expect(controller.getState().requestPhase).toBe("detached");
    expect(controller.getState().detachedReason).toBe("canceled_by_user");
  });

  it.each(["before", "after"] as const)(
    "preserves the panel detach reason when Chrome notifies %s the detach callback",
    async (notify) => {
      const controller = makeController();
      await controller.hydrate();
      await controller.armActiveTab();
      await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", pausedRequest("held"));
      const finished = deferred<void>();
      debuggerApi.detach.mockReturnValueOnce(finished.promise);
      const detach = controller.handleCommand({ type: "detach" });

      if (notify === "before") {
        await controller.handleDebuggerDetach({ tabId: 12 }, "canceled_by_user");
        expect(controller.getState().detachedReason).toBe("detached_from_panel");
      }
      finished.resolve();
      await detach;
      if (notify === "after") {
        await controller.handleDebuggerDetach({ tabId: 12 }, "canceled_by_user");
      }

      expect(controller.getState()).toMatchObject({
        debuggerStatus: "detached",
        detachedReason: "detached_from_panel",
        queue: [],
      });
    },
  );

  it("auto-continues non matching requests without queueing them", async () => {
    const controller = new StoplightController({
      wasm: createMockWasm(),
      debuggerApi,
      tabsApi,
      sessionStorage: createStorage(),
      localStorage: createStorage(),
      clock: () => 500,
    });

    await controller.hydrate();
    await controller.armActiveTab();

    debuggerApi.sendCommand.mockClear();
    await controller.handleDebuggerEvent(
      { tabId: 12 },
      "Fetch.requestPaused",
      {
        requestId: "asset-1",
        request: {
          url: "https://example.com/assets/logo.png",
          method: "GET",
          headers: {},
        },
        resourceType: "Image",
      },
    );

    expect(controller.getState().queue).toHaveLength(0);
    expect(debuggerApi.sendCommand).toHaveBeenCalledExactlyOnceWith(
      { tabId: 12 },
      "Fetch.continueRequest",
      { requestId: "asset-1" },
    );
  });

  it("rejects a same-tab navigation before attaching", async () => {
    const controller = makeController();
    await controller.hydrate();
    tabsApi.query.mockResolvedValue([{ id: 12, url: "https://example.com/changed" }]);
    await controller.armActiveTab(12, "https://example.com/dashboard");
    expect(debuggerApi.attach).not.toHaveBeenCalled();
    expect(controller.getState().armTarget.tabUrl).toBe("https://example.com/changed");
  });

  it.each(["/dashboard", "/next-page"])(
    "keeps the attached tab's queue and allowlist when the reviewed URL is %s",
    async (reviewedPath) => {
      const controller = makeController();
      await controller.hydrate();
      await controller.armActiveTab(12, "https://example.com/dashboard");
      const origins = ["https://example.com", "https://api.example.com"];
      await controller.updateAllowlist(origins);
      await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", pausedRequest("held"));
      const previousQueue = controller.getState().queue;
      debuggerApi.sendCommand.mockClear();
      const reviewedUrl = `https://example.com${reviewedPath}`;
      tabsApi.query.mockResolvedValue([{ id: 12, url: reviewedUrl }]);

      await controller.armActiveTab(12, reviewedUrl);

      expect(controller.getState()).toMatchObject({
        debuggerStatus: "attached",
        tabUrl: "https://example.com/dashboard",
        armTarget: { tabUrl: reviewedUrl },
        originAllowlist: origins,
        queue: previousQueue,
      });
      expect(debuggerApi.attach).toHaveBeenCalledTimes(1);
      expect(debuggerApi.detach).not.toHaveBeenCalled();
      expect(debuggerApi.sendCommand).not.toHaveBeenCalled();
      await controller.continueRequest("held");
      expect(debuggerApi.sendCommand).toHaveBeenCalledExactlyOnceWith(
        { tabId: 12 }, "Fetch.continueRequest", { requestId: "held" },
      );
    },
  );

  it("rechecks a retained website URL rather than trusting its old snapshot", async () => {
    const controller = makeController();
    await controller.hydrate();
    await controller.refreshArmTarget();
    tabsApi.query.mockResolvedValueOnce([{ id: 99, url: "chrome-extension://abcdefghijklmnopabcdefghijklmnop/sidepanel.html" }]);
    tabsApi.query.mockResolvedValueOnce([{ id: 12, url: "https://elsewhere.example/new" }]);
    await controller.armActiveTab(12, "https://example.com/dashboard");
    expect(debuggerApi.attach).not.toHaveBeenCalled();
    expect(controller.getState().armTarget.tabUrl).toBe("https://elsewhere.example/new");
  });

  it("rejects navigation during debugger attach before enabling interception", async () => {
    const controller = makeController();
    tabsApi.get.mockResolvedValue({ id: 12, url: "https://elsewhere.example/new", title: "Elsewhere" });
    await controller.hydrate();
    await controller.armActiveTab(12, "https://example.com/dashboard");
    expect(debuggerApi.detach).toHaveBeenCalledWith({ tabId: 12 });
    expect(debuggerApi.sendCommand.mock.calls.some(([, method]) => method === "Fetch.enable")).toBe(false);
  });

  it("does not enable interception after detach races an in-flight arm", async () => {
    const network = deferred<void>();
    debuggerApi.sendCommand.mockImplementation(async (_target, method) =>
      method === "Network.enable" ? network.promise : undefined);
    const controller = makeController();
    await controller.hydrate();
    const arm = controller.armActiveTab();
    await vi.waitFor(() => expect(debuggerApi.sendCommand.mock.calls.some(([, method]) => method === "Network.enable")).toBe(true));
    await controller.detach("canceled_by_user");
    network.resolve();
    await arm;
    expect(controller.getState().debuggerStatus).toBe("detached");
    expect(debuggerApi.sendCommand.mock.calls.some(([, method]) => method === "Fetch.enable")).toBe(false);
  });

  it("keeps restart detach failures visible and permits a later detach retry", async () => {
    const controller = makeController({ sessionStorage: createStorage({
      [SESSION_STORAGE_KEY]: { ...EMPTY_SESSION_STATE, tabId: 12, debuggerStatus: "attached" },
    }) });
    debuggerApi.detach.mockRejectedValueOnce(new Error("Transport temporarily unavailable"));
    await controller.hydrate();
    expect(controller.getState().debuggerStatus).toBe("error");
    expect(controller.getState().lastError).toContain("Retry Detach");
    await controller.detach("canceled_by_user");
    expect(controller.getState().debuggerStatus).toBe("detached");
  });

  it("deduplicates concurrent continuation and keeps a failed request recoverable", async () => {
    const controller = makeController();
    await controller.hydrate();
    await controller.armActiveTab();
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", pausedRequest("one"));
    debuggerApi.sendCommand.mockClear();
    const delivery = deferred<void>();
    debuggerApi.sendCommand.mockImplementation(async (_target, method) =>
      method === "Fetch.continueRequest" ? delivery.promise : undefined);
    const first = controller.continueRequest("one");
    const duplicates = [controller.continueRequest("one"), controller.continueRequest("one")];
    expect(debuggerApi.sendCommand).toHaveBeenCalledTimes(1);
    delivery.resolve();
    await Promise.all([first, ...duplicates]);
    expect(controller.getState().forwardedRequestCount).toBe(1);

    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", pausedRequest("two"));
    debuggerApi.sendCommand.mockRejectedValueOnce(new Error("Command failed"));
    await controller.continueRequest("two");
    expect(controller.getState().queue.map(({ id }) => id)).toEqual(["two"]);
    debuggerApi.sendCommand.mockResolvedValue(undefined);
    await controller.continueRequest("two");
    expect(controller.getState().queue).toEqual([]);
  });

  it("does not let an old continuation change a detached session", async () => {
    const controller = makeController();
    await controller.hydrate();
    await controller.armActiveTab();
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", pausedRequest("one"));
    const delivery = deferred<void>();
    debuggerApi.sendCommand.mockImplementation(async (_target, method) => method === "Fetch.continueRequest" ? delivery.promise : undefined);
    const first = controller.continueRequest("one");
    await controller.detach("canceled_by_user");
    delivery.resolve();
    await first;
    expect(controller.getState().debuggerStatus).toBe("detached");
    expect(controller.getState().requestPhase).toBe("detached");
    expect(controller.getState().forwardedRequestCount).toBe(0);
  });

  it.each(["bad name: rejected", "x-stoplight: safe\ninjected-without-colon"])("rejects invalid header draft %j without forwarding", async (headers) => {
    const errors: string[] = [];
    const controller = makeController();
    controller.subscribe((event) => { if (event.type === "error") errors.push(event.message); });
    await controller.hydrate();
    await controller.armActiveTab();
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", pausedRequest("one"));
    debuggerApi.sendCommand.mockClear();
    await controller.continueRequest("one", headers, "edited");
    expect(errors).toHaveLength(1);
    expect(debuggerApi.sendCommand).not.toHaveBeenCalled();
    expect(controller.getState().queue).toHaveLength(1);
    await controller.continueRequest("one");
    expect(debuggerApi.sendCommand).toHaveBeenCalledExactlyOnceWith({ tabId: 12 }, "Fetch.continueRequest", { requestId: "one" });
  });

  it("keeps a POST selectable for one unchanged continuation when preview normalization fails", async () => {
    const wasm = createMockWasm();
    vi.spyOn(wasm, "normalizeRequest").mockImplementationOnce(() => {
      throw new Error("Synthetic preview normalization failure");
    });
    const controller = makeController({ wasm });
    await controller.hydrate();
    await controller.armActiveTab();
    debuggerApi.sendCommand.mockClear();

    const source = { tabId: 12, sessionId: "fixture-debugger-session" };
    const paused = pausedRequest("preview-failed", "original café 🟢");
    await controller.handleDebuggerEvent(source, "Fetch.requestPaused", paused);

    expect(controller.getState().queue).toHaveLength(1);
    const [selected] = controller.getState().queue;
    expect(selected).toMatchObject({
      id: paused.requestId,
      url: paused.request.url,
      method: "POST",
      body: { text: "", editable: false, captureStatus: "unavailable" },
    });
    expect(debuggerApi.sendCommand).not.toHaveBeenCalled();

    await controller.handleCommand({
      type: "continueRequest",
      requestId: selected.id,
      headerText: "content-type: text/plain",
      bodyText: "edited",
    });
    expect(debuggerApi.sendCommand).not.toHaveBeenCalled();
    expect(controller.getState().queue).toEqual([selected]);

    const delivery = deferred<void>();
    debuggerApi.sendCommand.mockReturnValueOnce(delivery.promise);
    const first = controller.handleCommand({ type: "continueUnchanged", requestId: selected.id });
    const duplicate = controller.handleCommand({ type: "continueUnchanged", requestId: selected.id });

    expect(debuggerApi.sendCommand).toHaveBeenCalledExactlyOnceWith(
      source, "Fetch.continueRequest", { requestId: paused.requestId },
    );
    expect(controller.getState().queue).toEqual([selected]);

    delivery.resolve();
    await Promise.all([first, duplicate]);

    expect(debuggerApi.sendCommand).toHaveBeenCalledTimes(1);
    expect(controller.getState().queue).toEqual([]);
    expect(controller.getState().forwardedRequestCount).toBe(1);
  });

  it("preserves paused-event order across a slow first body capture", async () => {
    const body = deferred<{ postData: string }>();
    const controller = makeController();
    await controller.hydrate();
    await controller.armActiveTab();
    debuggerApi.sendCommand.mockImplementation(async (_target, method) => method === "Network.getRequestPostData" ? body.promise : undefined);
    const firstEvent = pausedRequest("one");
    firstEvent.request.postData = undefined;
    const first = controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", firstEvent);
    const second = controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", pausedRequest("two"));
    await vi.waitFor(() => expect(debuggerApi.sendCommand.mock.calls.some(([, method]) => method === "Network.getRequestPostData")).toBe(true));
    expect(controller.getState().queue).toEqual([]);
    body.resolve({ postData: "first body" });
    await Promise.all([first, second]);
    expect(controller.getState().queue.map(({ id }) => id)).toEqual(["one", "two"]);
  });

  it("discards a body lookup that finishes after detach without restoring captured data", async () => {
    const body = deferred<{ postData: string }>();
    const sessionStorage = createStorage();
    const controller = makeController({ sessionStorage });
    await controller.hydrate();
    await controller.armActiveTab();
    debuggerApi.sendCommand.mockImplementation(async (_target, method) => method === "Network.getRequestPostData" ? body.promise : undefined);
    const event = pausedRequest("one");
    event.request.postData = undefined;
    const captured = controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", event);
    await vi.waitFor(() => expect(debuggerApi.sendCommand.mock.calls.some(([, method]) => method === "Network.getRequestPostData")).toBe(true));
    await controller.detach("canceled_by_user");
    body.resolve({ postData: "private synthetic body" });
    await captured;
    expect(controller.getState().queue).toEqual([]);
    expect(JSON.stringify(await sessionStorage.get())).not.toContain("private synthetic body");
  });

  it("retains a held request when session storage fails instead of forwarding it", async () => {
    const sessionStorage = createStorage();
    const originalSet = sessionStorage.set;
    sessionStorage.set = async (items) => {
      if ((items[SESSION_STORAGE_KEY] as { holdingRequests: boolean }).holdingRequests) throw new Error("Storage quota exceeded");
      return originalSet(items);
    };
    const errors: string[] = [];
    const controller = makeController({ sessionStorage });
    controller.subscribe((event) => { if (event.type === "error") errors.push(event.message); });
    await controller.hydrate();
    await controller.armActiveTab();
    debuggerApi.sendCommand.mockClear();
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", pausedRequest("one"));
    expect(controller.getState().queue).toHaveLength(1);
    expect(debuggerApi.sendCommand).not.toHaveBeenCalled();
    expect(errors.at(-1)).toContain("Storage quota exceeded");
    await controller.continueRequest("one");
    expect(controller.getState().queue).toEqual([]);
  });

  it.each([
    { name: "missing textual capture", data: undefined, length: undefined, hasBody: true, method: "POST", status: "unavailable", editable: false },
    { name: "truncated textual capture", data: "partial", length: "100", hasBody: true, method: "POST", status: "truncated", editable: false },
    { name: "bodyless GET", data: undefined, length: undefined, hasBody: false, method: "GET", status: "complete", editable: true },
    { name: "complete empty POST", data: "", length: "0", hasBody: false, method: "POST", status: "complete", editable: true },
  ])("marks $name truthfully", async ({ data, length, hasBody, method, status, editable }) => {
    const controller = makeController();
    await controller.hydrate();
    await controller.armActiveTab();
    await controller.handleCommand({ type: "setHoldReads", holdReads: true });
    const event = pausedRequest("one");
    event.request.postData = data;
    event.request.hasPostData = hasBody;
    event.request.method = method;
    if (length) event.request.headers["content-length"] = length;
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", event);
    expect(controller.getState().queue[0]?.body).toMatchObject({ captureStatus: status, editable });
  });


  it("aborts replacement arming when the previous tab cannot detach", async () => {
    const controller = makeController();
    await controller.hydrate();
    await controller.armActiveTab();
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", pausedRequest("original"));
    debuggerApi.attach.mockClear();
    debuggerApi.detach.mockRejectedValueOnce(new Error("Transport temporarily unavailable"));
    tabsApi.query.mockResolvedValue([{ id: 13, url: "https://elsewhere.example/new" }]);
    await controller.armActiveTab(13, "https://elsewhere.example/new");
    expect(debuggerApi.attach).not.toHaveBeenCalled();
    expect(controller.getState().tabId).toBe(12);
    expect(controller.getState().queue.map(({ id }) => id)).toEqual(["original"]);
  });

  it("detaches the previous session when the reviewed target is a different tab", async () => {
    const controller = makeController();
    await controller.hydrate();
    await controller.armActiveTab(12, "https://example.com/dashboard");
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", pausedRequest("held"));
    const nextTab = { id: 13, url: "https://elsewhere.example/new" };
    tabsApi.query.mockResolvedValue([nextTab]);
    tabsApi.get.mockResolvedValue(nextTab);

    await controller.armActiveTab(nextTab.id, nextTab.url);

    expect(debuggerApi.detach).toHaveBeenCalledExactlyOnceWith({ tabId: 12 });
    expect(debuggerApi.attach).toHaveBeenLastCalledWith({ tabId: 13 }, "1.3");
    expect(controller.getState()).toMatchObject({
      debuggerStatus: "attached",
      tabId: 13,
      tabUrl: nextTab.url,
      queue: [],
    });
  });

  it("serializes storage so a delayed queue write cannot restore payloads after detach", async () => {
    const storage = createStorage();
    const originalSet = storage.set;
    const heldWrite = deferred<void>();
    let writingHeld = false;
    storage.set = async (items) => {
      if ((items[SESSION_STORAGE_KEY] as { holdingRequests: boolean }).holdingRequests) {
        writingHeld = true;
        await heldWrite.promise;
      }
      await originalSet(items);
    };
    const controller = makeController({ sessionStorage: storage });
    await controller.hydrate();
    await controller.armActiveTab();
    const pause = controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", pausedRequest("sensitive", "synthetic retained body"));
    await vi.waitFor(() => expect(writingHeld).toBe(true));
    const detach = controller.detach("canceled_by_user");
    await vi.waitFor(() => expect(controller.getState().debuggerStatus).toBe("detached"));
    heldWrite.resolve();
    await Promise.all([pause, detach]);
    expect(JSON.stringify(await storage.get())).not.toContain("synthetic retained body");
    expect((await storage.get(SESSION_STORAGE_KEY))[SESSION_STORAGE_KEY]).toMatchObject({ debuggerStatus: "detached", holdingRequests: false });
  });

  it("keeps captured requests out of session storage and writes only when the summary changes", async () => {
    const storage = createStorage();
    const write = vi.spyOn(storage, "set");
    const controller = makeController({ sessionStorage: storage });
    await controller.hydrate();
    await controller.armActiveTab();
    const writesWhileArmed = write.mock.calls.length;
    for (const id of ["one", "two", "three", "four"]) {
      await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", pausedRequest(id, `synthetic captured body ${id}`));
    }
    expect(controller.getState().queue).toHaveLength(4);
    // Only the first held request changes the stored summary.
    expect(write.mock.calls.length - writesWhileArmed).toBe(1);
    const stored = (await storage.get(SESSION_STORAGE_KEY))[SESSION_STORAGE_KEY] as Record<string, unknown>;
    expect(stored).toMatchObject({ debuggerStatus: "attached", tabId: 12, holdingRequests: true });
    expect(stored).not.toHaveProperty("queue");
    expect(JSON.stringify(await storage.get())).not.toMatch(/synthetic captured body|\/api\//);
  });

  it("labels a fetch() call as Fetch although Chrome's Fetch domain reports XHR", async () => {
    const controller = makeController();
    await controller.hydrate();
    await controller.armActiveTab();
    await controller.handleDebuggerEvent({ tabId: 12 }, "Network.requestWillBeSent", { requestId: "network-fetch", type: "Fetch" });
    await controller.handleDebuggerEvent({ tabId: 12 }, "Network.requestWillBeSent", { requestId: "network-xhr", type: "XHR" });
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", { ...pausedRequest("fetch"), resourceType: "XHR" });
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", { ...pausedRequest("xhr"), resourceType: "XHR" });
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", { ...pausedRequest("unknown"), resourceType: "XHR" });
    expect(controller.getState().queue.map(({ id, resourceType }) => [id, resourceType])).toEqual([
      ["fetch", "Fetch"], ["xhr", "XHR"], ["unknown", "XHR"],
    ]);
  });

  it("relabels a held request as Fetch when Chrome reports the fetch() call after holding it", async () => {
    const controller = makeController();
    await controller.hydrate();
    await controller.armActiveTab();
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", { ...pausedRequest("late"), resourceType: "XHR" });
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", { ...pausedRequest("xhr"), resourceType: "XHR" });
    expect(controller.getState().queue.map(({ resourceType }) => resourceType)).toEqual(["XHR", "XHR"]);
    await controller.handleDebuggerEvent({ tabId: 12 }, "Network.requestWillBeSent", { requestId: "network-late", type: "Fetch" });
    await controller.handleDebuggerEvent({ tabId: 12 }, "Network.requestWillBeSent", { requestId: "network-xhr", type: "XHR" });
    expect(controller.getState().queue.map(({ id, resourceType }) => [id, resourceType])).toEqual([["late", "Fetch"], ["xhr", "XHR"]]);
  });

  it("retries the detach on the next restart when the previous restart could not detach", async () => {
    const sessionStorage = createStorage({
      [SESSION_STORAGE_KEY]: { ...EMPTY_SESSION_STATE, queue: undefined, tabId: 12, debuggerStatus: "attached", holdingRequests: true },
    });
    debuggerApi.detach.mockRejectedValueOnce(new Error("Transport temporarily unavailable"));
    const first = makeController({ sessionStorage });
    await first.hydrate();
    expect(first.getState().debuggerStatus).toBe("error");
    expect((await sessionStorage.get(SESSION_STORAGE_KEY))[SESSION_STORAGE_KEY]).toMatchObject({ debuggerStatus: "error", holdingRequests: false });
    debuggerApi.detach.mockClear();
    const second = makeController({ sessionStorage });
    await second.hydrate();
    expect(debuggerApi.detach).toHaveBeenCalledExactlyOnceWith({ tabId: 12 });
    expect(second.getState().debuggerStatus).toBe("detached");
  });

  it("detaches after a restart that interrupted an errored session holding requests", async () => {
    const controller = makeController({ sessionStorage: createStorage({
      [SESSION_STORAGE_KEY]: { ...EMPTY_SESSION_STATE, queue: undefined, tabId: 12, debuggerStatus: "error", holdingRequests: true },
    }) });
    await controller.hydrate();
    expect(debuggerApi.detach).toHaveBeenCalledExactlyOnceWith({ tabId: 12 });
    expect(controller.getState()).toMatchObject({ debuggerStatus: "detached", queue: [] });
  });

  it("bounds oversized text previews and disallows replacing their original bodies", async () => {
    const controller = makeController();
    await controller.hydrate();
    await controller.armActiveTab();
    await controller.handleDebuggerEvent({ tabId: 12 }, "Fetch.requestPaused", pausedRequest("large", "a".repeat(1024 * 1024 + 1)));
    const body = controller.getState().queue[0]?.body;
    expect(body).toMatchObject({ captureStatus: "truncated", editable: false });
    expect(new TextEncoder().encode(body?.text).length).toBeLessThanOrEqual(1024 * 1024);
    debuggerApi.sendCommand.mockClear();
    await controller.continueRequest("large", "content-type: text/plain", "replacement");
    expect(debuggerApi.sendCommand).not.toHaveBeenCalled();
    await controller.continueRequest("large");
    expect(debuggerApi.sendCommand).toHaveBeenCalledExactlyOnceWith({ tabId: 12 }, "Fetch.continueRequest", { requestId: "large" });
  });

  // The fixtures below copy what Chrome 145 and 158 send in Fetch.requestPaused.
  describe("with the events Chrome really sends", () => {
    const source = { tabId: 12 };
    const invalidInterception = () => new Error('{"code":-32602,"message":"Invalid InterceptionId."}');
    const stillPaused = () => new Error('{"code":-32000,"message":"Can only get response body on HeadersReceived pattern matched requests."}');
    const base64 = (body: string | number[]) => Buffer.from(body as string).toString("base64");

    async function armed(overrides: Partial<ControllerDependencies> = {}) {
      const errors: string[] = [];
      const controller = makeController(overrides);
      controller.subscribe((event) => { if (event.type === "error") errors.push(event.message); });
      await controller.hydrate();
      await controller.armActiveTab();
      debuggerApi.sendCommand.mockClear();
      return { controller, errors };
    }

    function commands(method: string) {
      return debuggerApi.sendCommand.mock.calls.filter(([, sent]) => sent === method).map(([, , params]) => params);
    }

    // A request without a body carries neither hasPostData nor postData.
    function bodyless(id: string, method: string) {
      return {
        requestId: id, networkId: `network-${id}`, resourceType: "Fetch",
        request: {
          url: `https://example.com/api/items/${id}`, method,
          headers: { Accept: "*/*", "User-Agent": "fixture", "x-token": "original" },
        },
      };
    }

    function withBody(id: string, request: Record<string, unknown>, contentType = "application/json") {
      return {
        requestId: id, networkId: `network-${id}`, resourceType: "Fetch",
        request: {
          url: `https://example.com/api/${id}`, method: "POST",
          headers: { "content-type": contentType, "x-token": "original" } as Record<string, string>,
          hasPostData: true, ...request,
        },
      };
    }

    it.each(["DELETE", "POST", "PUT", "PATCH", "GET"])(
      "keeps a bodyless %s editable and sends a header edit without a body",
      async (method) => {
        const { controller, errors } = await armed();
        await controller.handleCommand({ type: "setHoldReads", holdReads: true });
        await controller.handleDebuggerEvent(source, "Fetch.requestPaused", bodyless("5", method));
        const [held] = controller.getState().queue;
        expect(held.body).toMatchObject({ kind: "empty", text: "", editable: true, captureStatus: "complete" });
        expect(debuggerApi.sendCommand).not.toHaveBeenCalled();

        await controller.handleCommand({
          type: "continueRequest", requestId: "5",
          headerText: held.headerText.replace("x-token: original", "x-token: edited"), bodyText: "",
        });

        expect(errors).toEqual([]);
        expect(commands("Fetch.continueRequest")).toEqual([{
          requestId: "5",
          headers: [
            { name: "Accept", value: "*/*" },
            { name: "User-Agent", value: "fixture" },
            { name: "x-token", value: "edited" },
          ],
        }]);
        expect(controller.getState().queue).toEqual([]);
      },
    );

    it("continues exactly like Continue Unchanged when neither draft was edited", async () => {
      const { controller } = await armed();
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("same", "line1\r\nline2\r\n"));
      // The body editor hands back LF line breaks. A header name in another
      // case, extra spaces and a blank line are not edits either.
      await controller.handleCommand({
        type: "continueRequest", requestId: "same",
        headerText: "Content-Type:   text/plain\n\n", bodyText: "line1\nline2\n",
      });
      expect(commands("Fetch.continueRequest")).toEqual([{ requestId: "same" }]);
      expect(controller.getState().forwardedRequestCount).toBe(1);
    });

    it("sends Chrome's own body bytes when the panel only spread one-line JSON over several lines", async () => {
      const original = '{"title":"Red light","tags":[1,2]}';
      const shown = '{\n  "title": "Red light",\n  "tags": [\n    1,\n    2\n  ]\n}';
      const { controller } = await armed();
      for (const id of ["untouched", "headers-only"]) {
        await controller.handleDebuggerEvent(source, "Fetch.requestPaused", withBody(id, { postData: original, postDataEntries: byteEntries(original) }));
      }
      const [held] = controller.getState().queue;
      await controller.handleCommand({ type: "continueRequest", requestId: "untouched", headerText: held.headerText, bodyText: shown });
      await controller.handleCommand({
        type: "continueRequest", requestId: "headers-only",
        headerText: held.headerText.replace("x-token: original", "x-token: edited"), bodyText: shown,
      });
      expect(commands("Fetch.continueRequest")).toEqual([
        { requestId: "untouched" },
        { requestId: "headers-only", headers: [{ name: "content-type", value: "application/json" }, { name: "x-token", value: "edited" }] },
      ]);
    });

    it("sends an edited body with its original CRLF line breaks and leaves the headers alone", async () => {
      const { controller } = await armed();
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("crlf", "line1\r\nline2\r\n"));
      const [held] = controller.getState().queue;
      await controller.handleCommand({
        type: "continueRequest", requestId: "crlf", headerText: held.headerText, bodyText: "line1\nline2\nX",
      });
      expect(commands("Fetch.continueRequest")).toEqual([{ requestId: "crlf", postData: base64("line1\r\nline2\r\nX") }]);
    });

    it.each([["bare CR", "a\rb\rc"], ["mixed", "a\nb\r\nc"]])("gives an edited body with %s line breaks its own line breaks back", async (_kind, original) => {
      const { controller } = await armed();
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("breaks", original));
      await controller.handleCommand({
        type: "continueRequest", requestId: "breaks", headerText: "content-type: text/plain", bodyText: "a\nb\nc!",
      });
      expect(commands("Fetch.continueRequest")).toEqual([{ requestId: "breaks", postData: base64(`${original}!`) }]);
    });

    it("sends an edited one-line JSON body on one line", async () => {
      const original = '{"title":"Red light","tags":[1,2]}';
      const { controller } = await armed();
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", withBody("json", { postData: original, postDataEntries: byteEntries(original) }));
      const [held] = controller.getState().queue;
      await controller.handleCommand({
        type: "continueRequest", requestId: "json", headerText: held.headerText,
        bodyText: '{\n  "title": "Red lights",\n  "tags": [\n    1,\n    2\n  ]\n}',
      });
      expect(commands("Fetch.continueRequest")).toEqual([{ requestId: "json", postData: base64('{"title":"Red lights","tags":[1,2]}') }]);
    });

    it("sends edited headers and leaves the body bytes to Chrome", async () => {
      const { controller } = await armed();
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("headers", "line1\r\nline2\r\n"));
      await controller.handleCommand({
        type: "continueRequest", requestId: "headers",
        headerText: "content-type: text/plain\nx-added: yes", bodyText: "line1\nline2\n",
      });
      expect(commands("Fetch.continueRequest")).toEqual([{
        requestId: "headers",
        headers: [{ name: "content-type", value: "text/plain" }, { name: "x-added", value: "yes" }],
      }]);
    });

    it("keeps a no-break space around a header value when another header is edited", async () => {
      const { controller } = await armed();
      const paused = withBody("space", { postData: "original", postDataEntries: byteEntries("original") }, "text/plain");
      paused.request.headers = { "x-name": "\u00a0both ends\u00a0", "x-token": "original" };
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", paused);
      const [held] = controller.getState().queue;
      await controller.handleCommand({
        type: "continueRequest", requestId: "space", headerText: held.headerText.replace("original", "edited"), bodyText: "original",
      });
      expect(commands("Fetch.continueRequest")).toEqual([{
        requestId: "space", headers: [{ name: "x-name", value: "\u00a0both ends\u00a0" }, { name: "x-token", value: "edited" }],
      }]);
    });

    // A network event shows each byte of a header value as one character. A pause event decodes the bytes
    // as UTF-8 and loses the letters that are not.
    const asBytes = (value: string) => Buffer.from(value, "utf8").toString("latin1");

    function announced(paused: ReturnType<typeof withBody>, headers: Record<string, string>) {
      return { requestId: paused.networkId, type: "Fetch", request: { url: paused.request.url, method: "POST", headers } };
    }

    it.each(["before", "after"])(
      "shows a header value that is not valid UTF-8 as the page sent it and keeps the headers inspect-only when Chrome announces the call %s holding it",
      async (order) => {
        const { controller, errors } = await armed();
        const paused = { ...withBody("latin1", { postData: "original", postDataEntries: byteEntries("original") }, "text/plain"), resourceType: "XHR" };
        paused.request.headers = { "content-type": "text/plain", "X-Name": "Josller", "x-city": "Zürich" };
        const sent = announced(paused, { "content-type": "text/plain", "X-Name": "José Müller", "x-city": asBytes("Zürich") });
        if (order === "before") await controller.handleDebuggerEvent(source, "Network.requestWillBeSent", sent);
        await controller.handleDebuggerEvent(source, "Fetch.requestPaused", paused);
        if (order === "after") await controller.handleDebuggerEvent(source, "Network.requestWillBeSent", sent);

        expect(controller.getState().queue).toHaveLength(1);
        const [held] = controller.getState().queue;
        expect.soft(held.headerText).toBe("content-type: text/plain\nX-Name: José Müller\nx-city: Zürich");
        expect.soft(held).toMatchObject({ headersReason: expect.stringContaining("not valid UTF-8"), resourceType: "Fetch", body: { editable: true } });

        await controller.handleCommand({
          type: "continueRequest", requestId: "latin1", headerText: held.headerText.replace("Zürich", "Bern"), bodyText: "original",
        });
        expect.soft(errors).toEqual([expect.stringContaining("inspect-only")]);
        expect.soft(commands("Fetch.continueRequest")).toEqual([]);

        await controller.handleCommand({ type: "continueRequest", requestId: "latin1", headerText: held.headerText, bodyText: "edited" });
        expect(commands("Fetch.continueRequest")).toEqual([{ requestId: "latin1", postData: base64("edited") }]);
        // The held request took the value with it. Nothing else keeps it.
        expect([...controller["watchedRequests"].values()].map(({ lostValues }) => [...lostValues])).toEqual([[]]);
      },
    );

    it.each([
      ["whose header values are all valid UTF-8", (paused: ReturnType<typeof withBody>) => announced(paused, { "x-city": asBytes("Zürich") })],
      ["that Chrome never announces, such as a worker's", () => null],
    ])("keeps the headers editable on a call %s", async (_what, announce) => {
      const { controller, errors } = await armed();
      const paused = withBody("utf8", { postData: "original", postDataEntries: byteEntries("original") }, "text/plain");
      paused.request.headers = { "x-token": "original", "x-city": "Zürich" };
      const sent = announce(paused);
      if (sent) await controller.handleDebuggerEvent(source, "Network.requestWillBeSent", sent);
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", paused);
      expect(controller.getState().queue[0].headersReason ?? null).toBeNull();
      await controller.handleCommand({
        type: "continueRequest", requestId: "utf8", headerText: "x-token: edited\nx-city: Zürich", bodyText: "original",
      });
      expect(errors).toEqual([]);
      expect(commands("Fetch.continueRequest")).toEqual([{
        requestId: "utf8", headers: [{ name: "x-token", value: "edited" }, { name: "x-city", value: "Zürich" }],
      }]);
    });

    it("sends an empty body only when the user cleared one", async () => {
      const { controller } = await armed();
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("cleared"));
      await controller.handleCommand({
        type: "continueRequest", requestId: "cleared", headerText: "content-type: text/plain", bodyText: "",
      });
      expect(commands("Fetch.continueRequest")).toEqual([{ requestId: "cleared", postData: "" }]);
    });

    it("shows a body that is not valid UTF-8 as binary and inspect-only while headers stay editable", async () => {
      const bytes = [0x7b, 0x22, 0x61, 0x22, 0x3a, 0xff, 0xfe, 0x80, 0x7d];
      const { controller, errors } = await armed();
      // Chrome's text preview has silently dropped the three invalid bytes.
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", withBody("lossy", {
        postData: '{"a":}', postDataEntries: [{ bytes: base64(bytes) }],
      }));
      const [held] = controller.getState().queue;
      expect(held.body).toMatchObject({ kind: "binary", text: '{"a":}', editable: false, captureStatus: "complete" });
      expect(held.body.reason).toMatch(/not valid UTF-8/);
      expect(debuggerApi.sendCommand).not.toHaveBeenCalled();

      await controller.handleCommand({
        type: "continueRequest", requestId: "lossy", headerText: held.headerText, bodyText: '{"a":1}',
      });
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("inspect-only");
      expect(debuggerApi.sendCommand).not.toHaveBeenCalled();

      await controller.handleCommand({
        type: "continueRequest", requestId: "lossy",
        headerText: held.headerText.replace("x-token: original", "x-token: edited"), bodyText: held.body.text,
      });
      expect(commands("Fetch.continueRequest")).toEqual([{
        requestId: "lossy",
        headers: [{ name: "content-type", value: "application/json" }, { name: "x-token", value: "edited" }],
      }]);
    });

    it("joins byte entries before decoding, so a character split across entries stays text", async () => {
      const { controller } = await armed();
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", withBody("split", {
        postData: "café", postDataEntries: [{ bytes: base64([0x63, 0x61, 0x66, 0xc3]) }, { bytes: base64([0xa9]) }],
      }, "text/plain"));
      expect(controller.getState().queue[0].body).toMatchObject({ text: "café", editable: true, captureStatus: "complete" });
    });

    it("does not offer base64 from Network.getRequestPostData as an editable body", async () => {
      const bytes = [0x1f, 0x8b, 0x08, 0x00, 0xff, 0xfe];
      const { controller } = await armed();
      debuggerApi.sendCommand.mockImplementation(async (_target, method) =>
        method === "Network.getRequestPostData" ? { postData: base64(bytes), base64Encoded: true } : undefined);
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", withBody("encoded", {}));
      expect(controller.getState().queue[0].body).toMatchObject({
        kind: "binary", text: "", editable: false, captureStatus: "complete",
      });
    });

    it("trusts looked-up text only when Chrome says it is the whole body", async () => {
      const { controller } = await armed();
      debuggerApi.sendCommand.mockImplementation(async (_target, method) =>
        method === "Network.getRequestPostData" ? { postData: "from the network domain", base64Encoded: false } : undefined);
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", withBody("looked-up", {}, "text/plain"));
      // An entry without bytes is a file or a stream, which the lookup leaves out.
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", withBody("with-file", { postDataEntries: [{ bytes: base64("a=") }, {}] }, "text/plain"));
      const [lookedUp, withFile] = controller.getState().queue;
      expect(lookedUp.body).toMatchObject({ text: "from the network domain", editable: true, captureStatus: "complete" });
      expect(withFile.body).toMatchObject({ text: "from the network domain", editable: false, captureStatus: "complete" });
      expect(withFile.body.reason).toMatch(/exact bytes/);
    });

    it("keeps a body inspect-only when Chrome exposes no exact bytes, and still sends header edits", async () => {
      const { controller, errors } = await armed();
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", withBody("unverified", { postData: "plain text" }, "text/plain"));
      const [held] = controller.getState().queue;
      expect(commands("Network.getRequestPostData")).toEqual([{ requestId: "network-unverified" }]);
      expect(held.body).toMatchObject({ text: "plain text", editable: false, captureStatus: "complete" });
      expect(held.body.reason).toMatch(/exact bytes/);

      await controller.handleCommand({ type: "continueRequest", requestId: "unverified", headerText: held.headerText, bodyText: "edited" });
      expect(errors).toHaveLength(1);
      expect(commands("Fetch.continueRequest")).toEqual([]);
      await controller.handleCommand({
        type: "continueRequest", requestId: "unverified",
        headerText: `${held.headerText}\nx-added: yes`, bodyText: held.body.text,
      });
      expect(commands("Fetch.continueRequest")).toEqual([{
        requestId: "unverified",
        headers: [
          { name: "content-type", value: "text/plain" },
          { name: "x-token", value: "original" },
          { name: "x-added", value: "yes" },
        ],
      }]);
    });

    it("keeps headers editable on a streamed body that cannot be read", async () => {
      const { controller, errors } = await armed();
      debuggerApi.sendCommand.mockImplementation(async (_target, method) => {
        if (method === "Network.getRequestPostData") throw new Error('{"code":-32000,"message":"No post data available for the request"}');
        return undefined;
      });
      // A ReadableStream body: hasPostData, one entry without bytes, no postData.
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", withBody("stream", { postDataEntries: [{}] }));
      const [held] = controller.getState().queue;
      expect(held.body).toMatchObject({ text: "", editable: false, captureStatus: "unavailable" });

      await controller.handleCommand({
        type: "continueRequest", requestId: "stream",
        headerText: held.headerText.replace("x-token: original", "x-token: edited"), bodyText: "",
      });
      expect(errors).toEqual([]);
      expect(commands("Fetch.continueRequest")).toEqual([{
        requestId: "stream",
        headers: [{ name: "content-type", value: "application/json" }, { name: "x-token", value: "edited" }],
      }]);
    });

    it("sends only edited headers for an inspect-only body", async () => {
      const wasm = createMockWasm();
      const normalizeRequest = wasm.normalizeRequest;
      wasm.normalizeRequest = (input) => {
        const request = normalizeRequest(input);
        request.body = { ...request.body, kind: "multipart", editable: false, reason: "Multipart payloads are inspect-only in v1." };
        return request;
      };
      const { controller, errors } = await armed({ wasm });
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", withBody("upload", {
        postData: "--b\r\nname=alpha\r\n--b--", postDataEntries: [{ bytes: base64("--b\r\nname=alpha\r\n--b--") }],
      }, "multipart/form-data; boundary=b"));
      const [held] = controller.getState().queue;

      await controller.handleCommand({
        type: "continueRequest", requestId: "upload",
        headerText: held.headerText.replace("x-token: original", "x-token: edited"), bodyText: held.body.text,
      });

      expect(errors).toEqual([]);
      expect(commands("Fetch.continueRequest")).toEqual([{
        requestId: "upload",
        headers: [{ name: "content-type", value: "multipart/form-data; boundary=b" }, { name: "x-token", value: "edited" }],
      }]);
    });

    it("removes a request the page cancelled and says so in plain language", async () => {
      const { controller, errors } = await armed();
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("ghost"));
      debuggerApi.sendCommand.mockRejectedValueOnce(invalidInterception());

      await controller.handleCommand({ type: "continueUnchanged", requestId: "ghost" });

      expect(controller.getState()).toMatchObject({ queue: [], requestPhase: "waiting", forwardedRequestCount: 0 });
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("POST /api/ghost was cancelled by the page");
      expect(errors[0]).not.toMatch(/[{}]|InterceptionId|32602/);
    });

    it("carries Play All on past a request the page cancelled", async () => {
      const { controller, errors } = await armed();
      for (const id of ["live-1", "ghost", "live-2"]) {
        await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest(id));
      }
      debuggerApi.sendCommand.mockImplementation(async (_target, method, params) => {
        if (method === "Fetch.continueRequest" && params?.requestId === "ghost") throw invalidInterception();
        return undefined;
      });

      await controller.handleCommand({ type: "continueAll" });

      expect(commands("Fetch.continueRequest")).toEqual([{ requestId: "live-1" }, { requestId: "ghost" }, { requestId: "live-2" }]);
      expect(controller.getState()).toMatchObject({ queue: [], requestPhase: "forwarded", forwardedRequestCount: 2 });
      expect(errors).toEqual(["1 held request had already been cancelled by the page and was removed from the queue."]);
    });

    it("drops a held request the page aborts but keeps a keepalive request Chrome can still send", async () => {
      const { controller, errors } = await armed();
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("aborted"));
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("keepalive"));
      // Chrome reports loadingFailed for both. Only its answer about the paused
      // request itself tells them apart.
      debuggerApi.sendCommand.mockImplementation(async (_target, method, params) => {
        if (method === "Fetch.getResponseBody") throw params?.requestId === "aborted" ? invalidInterception() : stillPaused();
        return undefined;
      });

      for (const id of ["aborted", "keepalive"]) {
        await controller.handleDebuggerEvent(source, "Network.loadingFailed", {
          requestId: `network-${id}`, type: "Fetch", canceled: true, errorText: "net::ERR_ABORTED",
        });
      }

      expect(controller.getState().queue.map(({ id }) => id)).toEqual(["keepalive"]);
      expect(controller.getState()).toMatchObject({ requestPhase: "held", forwardedRequestCount: 0 });
      expect(errors).toEqual([]);
      await controller.handleCommand({ type: "continueUnchanged", requestId: "keepalive" });
      expect(commands("Fetch.continueRequest")).toEqual([{ requestId: "keepalive" }]);
    });

    it("looks a second time when Chrome reports an abort before it lets the request go", async () => {
      vi.useFakeTimers();
      const { controller, errors } = await armed();
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("aborted"));
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("keepalive"));
      let gone = false;
      debuggerApi.sendCommand.mockImplementation(async (_target, method, params) => {
        if (method === "Fetch.getResponseBody") throw gone && params?.requestId === "aborted" ? invalidInterception() : stillPaused();
        return undefined;
      });

      for (const id of ["aborted", "keepalive"]) {
        await controller.handleDebuggerEvent(source, "Network.loadingFailed", {
          requestId: `network-${id}`, type: "Fetch", canceled: true, errorText: "net::ERR_ABORTED",
        });
      }
      gone = true;
      await vi.advanceTimersByTimeAsync(2_000);

      expect(controller.getState().queue.map(({ id }) => id)).toEqual(["keepalive"]);
      expect(errors).toEqual([]);
    });

    it("drops a request that the page cancels while it is on its way into the queue", async () => {
      const { controller, errors } = await armed();
      debuggerApi.sendCommand.mockImplementation(async (_target, method, params) => {
        if (method === "Fetch.getResponseBody") throw params?.requestId === "cancelled" ? invalidInterception() : stillPaused();
        return undefined;
      });

      // Chrome sends these without waiting for Stoplight.
      await Promise.all([
        controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("first")),
        controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("cancelled")),
        controller.handleDebuggerEvent(source, "Network.loadingFailed", {
          requestId: "network-cancelled", type: "Fetch", canceled: true, errorText: "net::ERR_ABORTED",
        }),
      ]);

      expect(controller.getState().queue.map(({ id }) => id)).toEqual(["first"]);
      expect(errors).toEqual([]);
    });

    it("drops a request that Chrome reports as cancelled before it reports it as held", async () => {
      vi.useFakeTimers();
      const { controller, errors } = await armed();
      debuggerApi.sendCommand.mockImplementation(async (_target, method) => {
        if (method === "Fetch.getResponseBody") throw invalidInterception();
        return undefined;
      });

      await controller.handleDebuggerEvent(source, "Network.loadingFailed", {
        requestId: "network-cancelled", type: "Fetch", canceled: true, errorText: "net::ERR_ABORTED",
      });
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("cancelled"));
      await vi.advanceTimersByTimeAsync(2_000);

      expect(controller.getState().queue).toEqual([]);
      expect(errors).toEqual([]);
    });

    it("drops held requests after a reload or navigation that Chrome reports no failure for", async () => {
      const { controller, errors } = await armed();
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("old-page"));
      debuggerApi.sendCommand.mockImplementation(async (_target, method) => {
        if (method === "Fetch.getResponseBody") throw invalidInterception();
        return undefined;
      });

      await controller.handleDebuggerEvent(source, "Network.requestWillBeSent", { requestId: "document-1", type: "Document" });
      await controller.handleDebuggerEvent(source, "Network.responseReceived", { requestId: "document-1", type: "Document" });
      // Until the new page has loaded, the old page may still own the request.
      expect(commands("Fetch.getResponseBody")).toEqual([]);
      expect(controller.getState().queue).toHaveLength(1);

      await controller.handleDebuggerEvent(source, "Network.loadingFinished", { requestId: "document-1" });

      expect(commands("Fetch.getResponseBody")).toEqual([{ requestId: "old-page" }]);
      expect(controller.getState()).toMatchObject({ queue: [], requestPhase: "waiting", forwardedRequestCount: 0 });
      expect(errors).toEqual([]);
    });

    it("leaves held requests alone when unrelated requests finish or fail", async () => {
      const { controller } = await armed({ clock: () => 1_000 });
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", pausedRequest("held"));
      await controller.handleDebuggerEvent(source, "Network.requestWillBeSent", { requestId: "image-1", type: "Image" });
      await controller.handleDebuggerEvent(source, "Network.loadingFinished", { requestId: "image-1" });
      await controller.handleDebuggerEvent(source, "Network.loadingFailed", { requestId: "other-fetch", type: "Fetch", canceled: true });
      expect(debuggerApi.sendCommand).not.toHaveBeenCalled();
      expect(controller.getState().queue).toHaveLength(1);
    });

    // The commands that SECURITY.md names for versions after 0.1.0-alpha.7. Keep the two lists the same by hand:
    // CI skips a change to SECURITY.md alone, so no test may read that file.
    const ALLOWED_COMMANDS = [
      "Fetch.continueRequest", "Fetch.enable", "Fetch.getResponseBody", "Network.enable", "Network.getRequestPostData",
      "Network.setBypassServiceWorker", "Runtime.runIfWaitingForDebugger", "Target.setAutoAttach",
    ];

    it("sends only the eight allowed commands while a note goes out edited and its reply arrives", async () => {
      const tab = { id: 12, url: NOTES_EXAMPLE_PAGE, title: "Practice page" };
      tabsApi.query.mockResolvedValue([tab]);
      tabsApi.get.mockResolvedValue(tab);
      const controller = makeController();
      await controller.hydrate();
      await controller.armActiveTab();
      const note = pausedRequest("note", '{"title":"Red light"}');
      note.request.url = NOTES_EXAMPLE_API;
      note.request.headers["content-type"] = "application/json";
      await controller.handleDebuggerEvent(source, "Fetch.requestPaused", note);
      await controller.handleCommand({
        type: "continueRequest", requestId: "note", headerText: "content-type: application/json", bodyText: '{"title":"Green light"}',
      });
      await controller.handleDebuggerEvent(source, "Network.responseReceived", {
        requestId: note.networkId, type: "Fetch", response: { url: NOTES_EXAMPLE_API, status: 201, mimeType: "application/json" },
      });
      await controller.handleDebuggerEvent(source, "Network.loadingFinished", { requestId: note.networkId, encodedDataLength: 23 });

      const sent = debuggerApi.sendCommand.mock.calls.map(([, method]) => method);
      expect(sent).toContain("Fetch.continueRequest");
      expect(commands("Fetch.enable")).toEqual([REQUEST_STAGE_ONLY]);
      expect(sent.filter((method) => !ALLOWED_COMMANDS.includes(method))).toEqual([]);
    });

    it("has no debugger command in any source file but the eight allowed ones", () => {
      const source = new URL("../", import.meta.url);
      const files = readdirSync(source, { recursive: true, encoding: "utf8" }).filter((name) => /(?<!\.test)\.ts$/.test(name));
      const calls = files.flatMap((name) => readFileSync(new URL(name, source), "utf8").split(".sendCommand(").slice(1));
      // A call that does not name its command shows its own first line. Only index.ts has one: it passes on the controller's.
      const inCode = calls.map((call) => /^\s*[\w.]+,\s*"([\w.]+)"/.exec(call)?.[1] ?? call.split("\n")[0]);
      expect([...new Set(inCode)].sort()).toEqual([...ALLOWED_COMMANDS, "target, method, commandParams, (result) => {"]);
    });

    describe("saving the allowlist", () => {
      const siteA = "https://example.com";
      const siteB = "https://other.example";
      const listA = [siteA, "https://api.example.com"];
      const listB = [siteB, "https://api.other.example"];

      function storedLists(localStorage: ReturnType<typeof createStorage>) {
        return localStorage.get(PREFERENCES_STORAGE_KEY)
          .then((snapshot) => (snapshot[PREFERENCES_STORAGE_KEY] as StoplightPreferences).allowlistsByOrigin);
      }

      function withSiteAList() {
        return createStorage({ [PREFERENCES_STORAGE_KEY]: { allowlistsByOrigin: { [siteA]: listA } } });
      }

      it.each([
        ["the origin the panel shows", siteB],
        ["no origin from the panel", undefined],
      ])("saves under the site the armed tab shows now when given %s", async (_label, siteOrigin) => {
        const localStorage = withSiteAList();
        const { controller } = await armed({ localStorage });
        // The armed tab navigates to another site. The session URL still says site A.
        tabsApi.query.mockResolvedValue([{ id: 12, url: `${siteB}/app`, title: "Other" }]);
        await controller.handleCommand({ type: "requestState" });
        expect(controller.getState()).toMatchObject({ tabUrl: `${siteA}/dashboard`, debuggerStatus: "attached" });
        expect(allowlistSiteOrigin(controller.getState())).toBe(siteB);

        await controller.handleCommand({ type: "updateAllowlist", origins: listB, siteOrigin });

        expect(await storedLists(localStorage)).toEqual({ [siteA]: listA, [siteB]: listB });
        expect(controller.getState().originAllowlist).toEqual(listB);
      });

      it("after a detach, shows and saves the list of the site on screen", async () => {
        const localStorage = withSiteAList();
        const { controller } = await armed({ localStorage });
        await controller.detach("detached_from_panel");
        tabsApi.query.mockResolvedValue([{ id: 13, url: `${siteB}/app`, title: "Other" }]);
        await controller.handleCommand({ type: "requestState" });
        // Site A's list from the last session is no longer the one on screen.
        expect(controller.getState().originAllowlist).toEqual([siteB]);

        await controller.handleCommand({ type: "updateAllowlist", origins: listB, siteOrigin: allowlistSiteOrigin(controller.getState()) });
        expect(await storedLists(localStorage)).toEqual({ [siteA]: listA, [siteB]: listB });

        tabsApi.query.mockResolvedValue([{ id: 12, url: `${siteA}/dashboard`, title: "Dashboard" }]);
        await controller.armActiveTab();
        expect(controller.getState()).toMatchObject({ debuggerStatus: "attached", originAllowlist: listA });
      });

      it("keeps the list of a session on another tab under that session's site", async () => {
        const localStorage = withSiteAList();
        const { controller } = await armed({ localStorage });
        tabsApi.query.mockResolvedValue([{ id: 13, url: `${siteB}/app`, title: "Other" }]);
        await controller.handleCommand({ type: "requestState" });
        expect(controller.getState().originAllowlist).toEqual(listA);
        expect(allowlistSiteOrigin(controller.getState())).toBe(siteA);

        const edited = [...listA, "https://cdn.example.com"];
        await controller.handleCommand({ type: "updateAllowlist", origins: edited });
        expect(await storedLists(localStorage)).toEqual({ [siteA]: edited });
      });

      it("keeps both lists when two sites save at the same time", async () => {
        const localStorage = withSiteAList();
        const { controller } = await armed({ localStorage });
        const edited = [...listA, "https://cdn.example.com"];
        await Promise.all([
          controller.handleCommand({ type: "updateAllowlist", origins: edited, siteOrigin: siteA }),
          controller.handleCommand({ type: "updateAllowlist", origins: listB, siteOrigin: siteB }),
        ]);
        expect(await storedLists(localStorage)).toEqual({ [siteA]: edited, [siteB]: listB });
      });

      describe("when the save fails", () => {
        async function afterFailedSave() {
          const localStorage = withSiteAList();
          const set = vi.spyOn(localStorage, "set").mockRejectedValueOnce(new Error("Storage quota exceeded"));
          const { controller } = await armed({ localStorage });
          const shown: unknown[] = [];
          controller.subscribe((event) => {
            if (event.type === "error") shown.push(event.message);
            if (event.type === "state") shown.push(event.state.originAllowlist);
          });
          shown.length = 0;
          // The panel's port does not wait for a command, so a rejection would reach nobody.
          await controller.handleCommand({
            type: "updateAllowlist", origins: [...listA, "https://unsaved.example"], siteOrigin: siteA,
          }).catch(() => undefined);
          return { controller, set, shown };
        }

        it("says so and shows the panel the list the armed session keeps", async () => {
          const { controller, shown } = await afterFailedSave();
          expect(shown).toEqual([
            "Could not save the allowlist: Storage quota exceeded. The list has not changed.",
            listA,
          ]);
          expect(controller.getState()).toMatchObject({ debuggerStatus: "attached", originAllowlist: listA });
        });

        it("arms the site with its saved list the next time", async () => {
          const { controller } = await afterFailedSave();
          await controller.detach("detached_from_panel");
          await controller.armActiveTab();
          expect(controller.getState()).toMatchObject({ debuggerStatus: "attached", originAllowlist: listA });
        });

        it("does not store the list with the next setting that is saved", async () => {
          const { controller, set } = await afterFailedSave();
          await controller.handleCommand({ type: "setHoldReads", holdReads: true });
          expect(set).toHaveBeenLastCalledWith({
            [PREFERENCES_STORAGE_KEY]: { allowlistsByOrigin: { [siteA]: listA }, holdReads: true },
          });
        });
      });
    });

    describe("reads and writes", () => {
      // Saved by a version without the switch, as an update finds it.
      const savedBeforeTheSwitch = { allowlistsByOrigin: { "https://example.com": ["https://example.com"] } };

      function holdReads(controller: StoplightController, on = true) {
        return controller.handleCommand({ type: "setHoldReads", holdReads: on });
      }

      function preflight(id: string, method: string) {
        const { request, ...event } = bodyless(id, "OPTIONS");
        return { ...event, request: { ...request, headers: { ...request.headers, "Access-Control-Request-Method": method } } };
      }

      it.each(["GET", "HEAD"])("lets a %s go at once, unchanged, while Also hold reads is off", async (method) => {
        const { controller } = await armed({ localStorage: createStorage({ [PREFERENCES_STORAGE_KEY]: savedBeforeTheSwitch }) });
        await controller.handleDebuggerEvent(source, "Fetch.requestPaused", bodyless("read", method));

        expect(controller.getState().queue).toEqual([]);
        expect(debuggerApi.sendCommand).toHaveBeenCalledExactlyOnceWith(source, "Fetch.continueRequest", { requestId: "read" });
      });

      it("holds the same GET once Also hold reads is on", async () => {
        const { controller } = await armed();
        await holdReads(controller);
        await controller.handleDebuggerEvent(source, "Fetch.requestPaused", bodyless("read", "GET"));

        expect(controller.getState().queue.map(({ id }) => id)).toEqual(["read"]);
        expect(debuggerApi.sendCommand).not.toHaveBeenCalled();
      });

      it.each([
        ["a POST", "off"], ["a POST", "on"],
        ["the CORS preflight of a PUT", "off"], ["the CORS preflight of a PUT", "on"], ["the CORS preflight of a GET", "off"],
      ])("holds %s with Also hold reads %s", async (kind, setting) => {
        const { controller } = await armed();
        if (setting === "on") await holdReads(controller);
        const paused = kind === "a POST" ? pausedRequest("write") : preflight("write", kind.slice(-3));
        await controller.handleDebuggerEvent(source, "Fetch.requestPaused", paused);

        expect(controller.getState().queue.map(({ id }) => id)).toEqual(["write"]);
        expect(debuggerApi.sendCommand).not.toHaveBeenCalled();
      });

      it.each(["PUT", "PATCH", "DELETE", "PURGE"])("holds a %s while Also hold reads is off", async (method) => {
        const { controller } = await armed();
        await controller.handleDebuggerEvent(source, "Fetch.requestPaused", bodyless("write", method));

        expect(controller.getState().queue.map(({ id }) => id)).toEqual(["write"]);
        expect(debuggerApi.sendCommand).not.toHaveBeenCalled();
      });

      it("lets a GET go at once again after Also hold reads is switched on and back off", async () => {
        const { controller } = await armed();
        await holdReads(controller);
        await holdReads(controller, false);
        await controller.handleDebuggerEvent(source, "Fetch.requestPaused", bodyless("read", "GET"));

        expect(controller.getState().queue).toEqual([]);
        expect(commands("Fetch.continueRequest")).toEqual([{ requestId: "read" }]);
      });

      it.each(["true", 1])("treats a stored Also hold reads of %j as off", async (stored) => {
        const localStorage = createStorage({ [PREFERENCES_STORAGE_KEY]: { ...savedBeforeTheSwitch, holdReads: stored } });
        const { controller } = await armed({ localStorage });
        const shown: boolean[] = [];
        controller.subscribe((event) => { if (event.type === "holdReads") shown.push(event.holdReads); });
        await controller.handleDebuggerEvent(source, "Fetch.requestPaused", bodyless("read", "GET"));

        expect(shown).toEqual([false]);
        expect(controller.getState().queue).toEqual([]);
      });

      it.each(["before", "after"])(
        "does not report a read it let through when Chrome sends the network event %s the pause",
        async (order) => {
          const { controller } = await armed();
          const notices: InterceptionNotice[] = [];
          controller.subscribe((event) => { if (event.type === "interception") notices.push(event.notice); });
          const read = bodyless("read", "GET");
          const sent = () => controller.handleDebuggerEvent(source, "Network.requestWillBeSent", {
            requestId: read.networkId, type: "Fetch", request: { url: read.request.url, method: "GET" },
          });
          const paused = () => controller.handleDebuggerEvent(source, "Fetch.requestPaused", read);
          if (order === "before") {
            await sent();
            await paused();
          } else {
            await paused();
            await sent();
          }
          await controller.handleDebuggerEvent(source, "Network.responseReceived", { requestId: read.networkId, type: "Fetch", response: {} });

          expect(controller.getState().queue).toEqual([]);
          expect(notices.at(-1)?.unheldCount).toBe(0);
        },
      );

      it("saves Also hold reads with the allowlists, keeps it across a restart and tells the panel", async () => {
        const localStorage = createStorage({ [PREFERENCES_STORAGE_KEY]: savedBeforeTheSwitch });
        const { controller } = await armed({ localStorage });
        const shown: boolean[] = [];
        controller.subscribe((event) => { if (event.type === "holdReads") shown.push(event.holdReads); });
        await holdReads(controller);

        expect((await localStorage.get(PREFERENCES_STORAGE_KEY))[PREFERENCES_STORAGE_KEY]).toEqual({ ...savedBeforeTheSwitch, holdReads: true });
        const { controller: restarted } = await armed({ localStorage });
        restarted.subscribe((event) => { if (event.type === "holdReads") shown.push(event.holdReads); });
        expect(shown).toEqual([false, true, true]);
        await restarted.handleDebuggerEvent(source, "Fetch.requestPaused", bodyless("read", "GET"));
        expect(restarted.getState().queue.map(({ id }) => id)).toEqual(["read"]);
      });

      it("keeps the old setting, puts the panel's box back and says so when the save fails", async () => {
        const localStorage = { ...createStorage(), async set() { throw new Error("Storage quota exceeded"); } };
        const { controller, errors } = await armed({ localStorage });
        const shown: boolean[] = [];
        controller.subscribe((event) => { if (event.type === "holdReads") shown.push(event.holdReads); });
        // The panel's port does not wait for a command, so a rejection would reach nobody.
        await holdReads(controller).catch(() => undefined);

        expect.soft(errors).toEqual([expect.stringContaining("Storage quota exceeded")]);
        expect.soft(shown).toEqual([false, false]);
        await controller.handleDebuggerEvent(source, "Fetch.requestPaused", bodyless("read", "GET"));
        expect(controller.getState().queue).toEqual([]);
      });

      it("applies Also hold reads only once it is saved", async () => {
        const saved = deferred<void>();
        const { controller } = await armed({ localStorage: { ...createStorage(), set: () => saved.promise } });
        const switching = holdReads(controller);
        await controller.handleDebuggerEvent(source, "Fetch.requestPaused", bodyless("early", "GET"));
        saved.resolve();
        await switching;
        await controller.handleDebuggerEvent(source, "Fetch.requestPaused", bodyless("later", "GET"));

        expect(controller.getState().queue.map(({ id }) => id)).toEqual(["later"]);
      });

      it("saves both Also hold reads and an allowlist sent right after it", async () => {
        const localStorage = createStorage();
        const { controller } = await armed({ localStorage });
        const origins = ["https://example.com", "https://api.example.com"];
        await Promise.all([
          holdReads(controller),
          controller.handleCommand({ type: "updateAllowlist", origins }),
        ]);

        expect((await localStorage.get(PREFERENCES_STORAGE_KEY))[PREFERENCES_STORAGE_KEY]).toEqual({
          allowlistsByOrigin: { "https://example.com": origins }, holdReads: true,
        });
      });
    });
  });

  describe("traffic that bypasses interception", () => {
    const page = { tabId: 12 };
    const frame = { tabId: 12, sessionId: "frame-session" };

    async function armedWithNotices() {
      const controller = makeController();
      const notices: InterceptionNotice[] = [];
      controller.subscribe((event) => {
        if (event.type === "interception") notices.push(event.notice);
      });
      await controller.armActiveTab();
      return { controller, notices, latest: () => notices[notices.length - 1] };
    }

    it.each(["Chrome/118.0.0.0", "Chrome/124.0.0.0", "unknown"])(
      "keeps the tab working without pausing child targets on %s",
      async (userAgent) => {
        vi.stubGlobal("navigator", { userAgent });
        const { controller, latest } = await armedWithNotices();
        expect(latest().unavailable).toEqual(["childFrames"]);
        expect(controller.getState().debuggerStatus).toBe("attached");
        expect(debuggerApi.sendCommand.mock.calls.map(([, method]) => method)).toEqual([
          "Network.enable", "Network.setBypassServiceWorker", "Fetch.enable",
        ]);

        debuggerApi.sendCommand.mockClear();
        await controller.handleDebuggerEvent(page, "Target.attachedToTarget", {
          sessionId: frame.sessionId, targetInfo: { type: "iframe" },
        });
        expect(debuggerApi.sendCommand).not.toHaveBeenCalled();
        await controller.handleDebuggerEvent(page, "Fetch.requestPaused", pausedRequest("main"));
        await controller.continueRequest("main");
        expect(debuggerApi.sendCommand).toHaveBeenCalledWith(page, "Fetch.continueRequest", { requestId: "main" });
      },
    );

    it("sets up holding in a cross-site frame before letting it run on Chrome 125", async () => {
      vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 Chrome/125.0.0.0 Safari/537.36" });
      const { controller } = await armedWithNotices();
      expect(debuggerApi.sendCommand).toHaveBeenCalledWith(page, "Target.setAutoAttach", {
        autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
      });
      debuggerApi.sendCommand.mockClear();
      await controller.handleDebuggerEvent(page, "Target.attachedToTarget", {
        sessionId: frame.sessionId, targetInfo: { type: "iframe", url: "https://widgets.example.net/" }, waitingForDebugger: true,
      });
      expect(debuggerApi.sendCommand.mock.calls.map(([target, method]) => [target, method])).toEqual([
        [frame, "Network.enable"],
        [frame, "Network.setBypassServiceWorker"],
        [frame, "Fetch.enable"],
        [frame, "Target.setAutoAttach"],
        [frame, "Runtime.runIfWaitingForDebugger"],
      ]);
      expect(debuggerApi.sendCommand).toHaveBeenCalledWith(frame, "Fetch.enable", REQUEST_STAGE_ONLY);
    });

    it("lets a worker run without setting up holding twice", async () => {
      const { controller } = await armedWithNotices();
      debuggerApi.sendCommand.mockClear();
      await controller.handleDebuggerEvent(page, "Target.attachedToTarget", {
        sessionId: "worker-session", targetInfo: { type: "worker" }, waitingForDebugger: true,
      });
      expect(debuggerApi.sendCommand).toHaveBeenCalledExactlyOnceWith(
        { tabId: 12, sessionId: "worker-session" }, "Runtime.runIfWaitingForDebugger",
      );
    });

    it("never leaves a frame paused, and says its requests are not held, when set-up fails", async () => {
      const { controller, latest } = await armedWithNotices();
      debuggerApi.sendCommand.mockClear();
      debuggerApi.sendCommand.mockImplementation(async (_target, method) => {
        if (method === "Fetch.enable") throw new Error("Not allowed");
      });
      await controller.handleDebuggerEvent(page, "Target.attachedToTarget", {
        sessionId: frame.sessionId, targetInfo: { type: "iframe" }, waitingForDebugger: true,
      });
      expect(debuggerApi.sendCommand).toHaveBeenLastCalledWith(frame, "Runtime.runIfWaitingForDebugger");
      expect(latest().unavailable).toEqual(["childFrames"]);
    });

    it("says which kinds of traffic Chrome would not let it hold", async () => {
      debuggerApi.sendCommand.mockImplementation(async (_target, method) => {
        if (method === "Network.setBypassServiceWorker" || method === "Target.setAutoAttach") throw new Error("Not allowed");
      });
      const { controller, latest } = await armedWithNotices();
      expect(controller.getState().debuggerStatus).toBe("attached");
      expect(latest().unavailable).toEqual(["serviceWorkerBypass", "childFrames"]);
      expect(latest().serviceWorkerBypassed).toBe(false);
    });

    it("holds a frame's request through the frame's own session and drops it when the frame goes away", async () => {
      const { controller } = await armedWithNotices();
      await controller.handleDebuggerEvent(frame, "Fetch.requestPaused", pausedRequest("in-frame"));
      expect(controller.getState().queue.map((request) => request.id)).toEqual(["in-frame"]);

      await controller.handleDebuggerEvent(page, "Target.detachedFromTarget", { sessionId: frame.sessionId });
      expect(controller.getState().queue).toEqual([]);
      expect(controller.getState().forwardedRequestCount).toBe(0);
    });

    it("shows a frame's header value as the page sent it when Chrome announces the call after holding it", async () => {
      const { controller } = await armedWithNotices();
      await controller.handleDebuggerEvent(page, "Target.attachedToTarget", {
        sessionId: frame.sessionId, targetInfo: { type: "iframe" },
      });
      const paused = pausedRequest("in-frame");
      paused.request.headers = { "x-name": "Josller" };
      await controller.handleDebuggerEvent(frame, "Fetch.requestPaused", paused);
      await controller.handleDebuggerEvent(frame, "Network.requestWillBeSent", {
        requestId: paused.networkId, type: "Fetch",
        request: { url: paused.request.url, method: "POST", headers: { "x-name": "José Müller" } },
      });
      expect(controller.getState().queue.map((request) => request.headerText)).toEqual(["x-name: José Müller"]);
    });

    it("counts an allowlisted request that got a response without ever being held", async () => {
      const { controller, latest } = await armedWithNotices();
      expect(latest()).toEqual({ unheldCount: 0, serviceWorkerBypassed: true, lastUnheld: null, unavailable: [] });

      await controller.handleDebuggerEvent(page, "Network.requestWillBeSent", {
        requestId: "n1", type: "Fetch", request: { url: "https://example.com/api/save", method: "POST", headers: { "x-name": "José" } },
      });
      await controller.handleDebuggerEvent(page, "Network.responseReceived", {
        requestId: "n1", type: "Fetch", response: { status: 200, fromServiceWorker: true },
      });
      expect(latest().unheldCount).toBe(1);
      // Nothing else of the request, such as a header value, goes to the panel.
      expect(latest().lastUnheld).toEqual({ method: "POST", url: "https://example.com/api/save", reason: "serviceWorker" });
    });

    // Chrome keeps the request ID across a redirect and reports the redirect response with the next request.
    function redirect(status: number, method: string) {
      const url = "https://example.com/api/redirected";
      return {
        sent: { requestId: "network-write", type: "Fetch", request: { url, method }, redirectResponse: { status, fromServiceWorker: false } },
        paused: { requestId: "redirected", networkId: "network-write", resourceType: "XHR", request: { url, method, headers: {} } },
      };
    }

    it.each(["before", "after"])(
      "reports an unheld POST exactly once when Chrome pauses the GET it redirects to %s announcing it",
      async (order) => {
        const { controller, latest } = await armedWithNotices();
        const { sent, paused } = redirect(303, "GET");
        await controller.handleDebuggerEvent(page, "Network.requestWillBeSent", {
          requestId: "network-write", type: "Fetch", request: { url: "https://example.com/api/save", method: "POST" },
        });
        if (order === "before") await controller.handleDebuggerEvent(page, "Fetch.requestPaused", paused);
        await controller.handleDebuggerEvent(page, "Network.requestWillBeSent", sent);
        if (order === "after") await controller.handleDebuggerEvent(page, "Fetch.requestPaused", paused);
        await controller.handleDebuggerEvent(page, "Network.responseReceived", { requestId: "network-write", type: "Fetch", response: {} });

        expect(controller.getState().queue).toEqual([]);
        expect(latest()).toMatchObject({
          unheldCount: 1,
          lastUnheld: { method: "POST", url: "https://example.com/api/save", reason: "notIntercepted" },
        });
      },
    );

    it.each([[303, "GET"], [307, "POST"]])("does not report a held POST that a %i redirects to a %s", async (status, method) => {
      const { controller, notices } = await armedWithNotices();
      const before = notices.length;
      const held = pausedRequest("write");
      const { sent, paused } = redirect(status, method);
      await controller.handleDebuggerEvent(page, "Network.requestWillBeSent", {
        requestId: held.networkId, type: "Fetch", request: { url: held.request.url, method: "POST" },
      });
      await controller.handleDebuggerEvent(page, "Fetch.requestPaused", held);
      await controller.handleCommand({ type: "continueUnchanged", requestId: "write" });
      // Chrome can pause the next request before it announces it.
      await controller.handleDebuggerEvent(page, "Fetch.requestPaused", paused);
      await controller.handleDebuggerEvent(page, "Network.requestWillBeSent", sent);
      await controller.handleDebuggerEvent(page, "Network.responseReceived", { requestId: held.networkId, type: "Fetch", response: {} });

      expect(notices.length).toBe(before);
    });

    describe("counts each call that Chrome announces under one network id on its own", () => {
      type Call = [method: string, url: string];
      const first = "https://example.com/api/first";
      const second = "https://example.com/api/second";
      const announce = ([method, url]: Call, redirect: object = {}) =>
        ["Network.requestWillBeSent", { requestId: "n1", type: "Fetch", request: { method, url }, ...redirect }] as const;
      const pause = ([method, url]: Call) =>
        ["Fetch.requestPaused", { requestId: `${method} ${url}`, networkId: "n1", resourceType: "XHR", request: { method, url, headers: {} } }] as const;
      // Chrome sends this when a call goes out.
      const leaves = ["Network.requestWillBeSentExtraInfo", { requestId: "n1", headers: { cookie: "a=b" } }] as const;
      const answered = ["Network.responseReceived", { requestId: "n1", type: "Fetch", response: {} }] as const;
      const failed = ["Network.loadingFailed", { requestId: "n1", type: "Fetch", errorText: "net::ERR_FAILED" }] as const;
      const byServer = { redirectHasExtraInfo: true, redirectResponse: { fromServiceWorker: false } };
      const byExtension = { redirectHasExtraInfo: false, redirectResponse: { fromServiceWorker: false } };
      const byServiceWorker = { redirectHasExtraInfo: false, redirectResponse: { fromServiceWorker: true } };
      const post: Call = ["POST", first];
      const next: Call = ["POST", second];
      const read: Call = ["GET", second];
      const away: Call = ["POST", "https://elsewhere.example.org/api"];

      it.each<[string, ReadonlyArray<readonly [string, unknown]>, string[], "serviceWorker"?]>([
        ["an unheld POST, its 307 held", [announce(post), leaves, announce(next, byServer), pause(next), leaves, answered], [first]],
        ["an unheld POST, its 307 held before it is announced", [announce(post), leaves, pause(next), announce(next, byServer), leaves, answered], [first]],
        ["an unheld POST, its 303 to a read held", [announce(post), leaves, announce(read, byServer), pause(read), leaves, answered], [first]],
        ["an unheld POST, its 303 to a read held before it is announced", [announce(post), leaves, pause(read), announce(read, byServer), leaves, answered], [first]],
        ["a held POST, its 307 unheld", [announce(post), pause(post), leaves, announce(next, byServer), leaves, answered], [second]],
        ["a POST held before it is announced, its 307 unheld", [pause(post), announce(post), leaves, announce(next, byServer), leaves, answered], [second]],
        ["a held POST, its 307 to the same address held", [announce(post), pause(post), leaves, announce(post, byServer), pause(post), leaves, answered], []],
        ["a POST and its 307 to the same address, each held before it is announced", [pause(post), announce(post), leaves, pause(post), announce(post, byServer), leaves, answered], []],
        ["a POST held before it is announced, its 307 to the same address unheld", [pause(post), announce(post), leaves, announce(post, byServer), leaves, answered], [first]],
        ["a POST off the allowlist, its 307 onto it unheld", [announce(away), pause(away), leaves, announce(next, byServer), leaves, answered], [second]],
        ["a POST that an extension redirects", [announce(post), announce(next, byExtension), pause(next), leaves, answered], []],
        ["a POST that an extension redirects, held before its new address is announced", [announce(post), pause(next), announce(next, byExtension), leaves, answered], []],
        ["a POST with keepalive that an extension redirects, held at its new address", [announce(post), pause(next), leaves, announce(next, byExtension), answered], []],
        ["a POST with keepalive and its two 307s to one address, each held", [announce(post), pause(post), leaves, pause(next), leaves, pause(next), leaves, announce(next, byServer), announce(next, byServer), answered], []],
        ["a POST that an extension answers with its own file", [announce(post), announce(["POST", "data:,"], byExtension), answered], []],
        ["a POST that an extension redirects off the allowlist", [announce(post), announce(away, byExtension), leaves, answered], [first]],
        ["a POST that a service worker redirects", [announce(post), announce(next, byServiceWorker), pause(next), leaves, answered], [first], "serviceWorker"],
        ["a POST that a service worker redirects to a read of its address", [announce(post), pause(["GET", first]), announce(["GET", first], byServiceWorker), leaves, answered], [first], "serviceWorker"],
        ["an unheld POST that fails after it left", [announce(post), leaves, failed], [first]],
        ["an unheld POST that gets no answer", [announce(post), leaves], [first]],
        ["a POST that fails before it leaves", [announce(post), failed], []],
        ["a held POST that fails", [announce(post), pause(post), leaves, failed], []],
      ])("%s", async (_name, events, unheld, reason) => {
        const { controller, notices, latest } = await armedWithNotices();
        await controller.handleCommand({ type: "setHoldReads", holdReads: true });
        const before = notices.length;
        for (const [method, params] of events) await controller.handleDebuggerEvent(page, method, params);

        expect(notices.slice(before).map((notice) => notice.lastUnheld)).toEqual(
          unheld.map((url) => ({ method: "POST", url, reason: reason ?? "notIntercepted" })),
        );
        expect(latest().unheldCount).toBe(unheld.length);
      });
    });

    it("does not count requests that were held, or that the allowlist leaves alone", async () => {
      const { controller, notices } = await armedWithNotices();
      const before = notices.length;
      const held = pausedRequest("held");
      await controller.handleDebuggerEvent(page, "Network.requestWillBeSent", {
        requestId: held.networkId, type: "Fetch", request: { url: held.request.url, method: "POST" },
      });
      await controller.handleDebuggerEvent(page, "Fetch.requestPaused", held);
      await controller.handleCommand({ type: "continueUnchanged", requestId: "held" });
      await controller.handleDebuggerEvent(page, "Network.responseReceived", { requestId: held.networkId, type: "Fetch", response: {} });

      await controller.handleDebuggerEvent(page, "Network.requestWillBeSent", {
        requestId: "other", type: "Fetch", request: { url: "https://analytics.example.org/collect", method: "POST" },
      });
      await controller.handleDebuggerEvent(page, "Network.responseReceived", { requestId: "other", type: "Fetch", response: {} });

      await controller.handleDebuggerEvent(page, "Network.requestWillBeSent", {
        requestId: "image", type: "Image", request: { url: "https://example.com/logo.png", method: "GET" },
      });
      await controller.handleDebuggerEvent(page, "Network.responseReceived", { requestId: "image", type: "Image", response: {} });

      expect(notices.length).toBe(before);
    });

    it("drops a frame's request that was still being captured when the frame went away", async () => {
      const { controller } = await armedWithNotices();
      const body = deferred<unknown>();
      debuggerApi.sendCommand.mockImplementation(async (_target, method) => method === "Network.getRequestPostData" ? body.promise : undefined);
      const paused = pausedRequest("late");
      paused.request.postData = undefined;
      const pausing = controller.handleDebuggerEvent(frame, "Fetch.requestPaused", paused);
      await vi.waitFor(() => expect(debuggerApi.sendCommand.mock.calls.some(([, method]) => method === "Network.getRequestPostData")).toBe(true));
      await controller.handleDebuggerEvent(page, "Target.detachedFromTarget", { sessionId: frame.sessionId });
      body.resolve({ postData: "x" });
      await pausing;
      expect(controller.getState().queue).toEqual([]);
    });

    it("lets a new frame run even when the session is in error", async () => {
      const { controller } = await armedWithNotices();
      await controller.handleDebuggerEvent(page, "Fetch.requestPaused", pausedRequest("one"));
      const state = controller.getState();
      (controller as unknown as { state: SessionState }).state = { ...state, debuggerStatus: "error" };
      debuggerApi.sendCommand.mockClear();
      await controller.handleDebuggerEvent(page, "Target.attachedToTarget", {
        sessionId: frame.sessionId, targetInfo: { type: "iframe" }, waitingForDebugger: true,
      });
      expect(debuggerApi.sendCommand).toHaveBeenCalledExactlyOnceWith(frame, "Runtime.runIfWaitingForDebugger");
    });

    it("keeps the tab's session when only a frame's debugger session ends", async () => {
      const { controller } = await armedWithNotices();
      await controller.handleDebuggerDetach(frame, "target_closed");
      expect(controller.getState().debuggerStatus).toBe("attached");
    });

    it("does not report traffic from before holding started, or blob reads", async () => {
      const controller = makeController();
      const notices: InterceptionNotice[] = [];
      controller.subscribe((event) => { if (event.type === "interception") notices.push(event.notice); });
      debuggerApi.sendCommand.mockImplementation(async (_target, method) => {
        if (method === "Network.setBypassServiceWorker") {
          // A polling page fires between Network.enable and Fetch.enable.
          await controller.handleDebuggerEvent(page, "Network.requestWillBeSent", {
            requestId: "early", type: "Fetch", request: { url: "https://example.com/api/poll", method: "POST" },
          });
        }
      });
      await controller.armActiveTab();
      await controller.handleDebuggerEvent(page, "Network.responseReceived", { requestId: "early", type: "Fetch", response: {} });
      // A blob read is always a GET, so hold reads too. Otherwise it is not watched at all.
      await controller.handleCommand({ type: "setHoldReads", holdReads: true });
      await controller.handleDebuggerEvent(page, "Network.requestWillBeSent", {
        requestId: "blob", type: "Fetch", request: { url: "blob:https://example.com/0f1e", method: "GET" },
      });
      await controller.handleDebuggerEvent(page, "Network.responseReceived", { requestId: "blob", type: "Fetch", response: {} });
      expect(notices.at(-1)?.unheldCount).toBe(0);
    });

    it("starts each session with a clean notice", async () => {
      const { controller, latest } = await armedWithNotices();
      await controller.handleDebuggerEvent(page, "Network.requestWillBeSent", {
        requestId: "n1", type: "XHR", request: { url: "https://example.com/api/a", method: "POST" },
      });
      await controller.handleDebuggerEvent(page, "Network.responseReceived", { requestId: "n1", type: "XHR", response: {} });
      expect(latest().unheldCount).toBe(1);
      expect(latest().lastUnheld?.reason).toBe("notIntercepted");

      await controller.detach("detached_from_panel");
      await controller.armActiveTab();
      expect(latest()).toEqual({ unheldCount: 0, serviceWorkerBypassed: true, lastUnheld: null, unavailable: [] });
    });
  });
});
