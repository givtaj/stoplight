import { describe, expect, it, vi } from "vitest";

import { EMPTY_SESSION_STATE, PORT_NAME, type PanelCommand, type WorkerEvent } from "../shared/types";
import { bindWorkerPort, createTabsApi } from "./index";

class ListenerSet<T extends (...args: never[]) => void> {
  private readonly listeners: T[] = [];

  addListener(listener: T): void {
    this.listeners.push(listener);
  }

  emit(...args: Parameters<T>): void {
    for (const listener of this.listeners) {
      listener(...args);
    }
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });

  return { promise, resolve, reject };
}

const panelUrl = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/sidepanel.html";

function createPort(name = PORT_NAME, senderUrl = panelUrl) {
  const messages = new ListenerSet<(message: PanelCommand) => void>();
  const disconnects = new ListenerSet<() => void>();
  const posted: WorkerEvent[] = [];

  return {
    port: {
      name,
      sender: { url: senderUrl },
      postMessage(message: WorkerEvent) {
        posted.push(message);
      },
      onMessage: {
        addListener(listener: (message: PanelCommand) => void) {
          messages.addListener(listener);
        },
      },
      onDisconnect: {
        addListener(listener: () => void) {
          disconnects.addListener(listener);
        },
      },
    },
    messages,
    disconnects,
    posted,
  };
}

type TestController = {
  subscribe(listener: (event: WorkerEvent) => void): () => void;
  handleCommand(command: PanelCommand): Promise<void>;
  handleDebuggerEvent(): Promise<void>;
  handleDebuggerDetach(): Promise<void>;
};

describe("bindWorkerPort", () => {
  it("buffers messages until the controller is ready", async () => {
    const pendingController = deferred<TestController>();
    const port = createPort();
    const handleCommand = vi.fn(async () => undefined);

    bindWorkerPort(port.port, pendingController.promise, panelUrl);
    port.messages.emit({ type: "requestState" });

    expect(handleCommand).not.toHaveBeenCalled();

    pendingController.resolve({
      subscribe(listener) {
        listener({ type: "state", state: EMPTY_SESSION_STATE });
        return () => undefined;
      },
      handleCommand,
      async handleDebuggerEvent() {
        return undefined;
      },
      async handleDebuggerDetach() {
        return undefined;
      },
    });

    await Promise.resolve();

    expect(port.posted).toEqual([{ type: "state", state: EMPTY_SESSION_STATE }]);
    expect(handleCommand).toHaveBeenCalledWith({ type: "requestState" });
  });

  it("surfaces bootstrap failures to the side panel port", async () => {
    const pendingController = deferred<TestController>();
    const port = createPort();

    bindWorkerPort(port.port, pendingController.promise, panelUrl);
    pendingController.reject(new Error("bootstrap failed"));

    await Promise.resolve();
    await Promise.resolve();

    expect(port.posted).toEqual([
      {
        type: "error",
        message: "bootstrap failed",
      },
    ]);
  });

  it("ignores a matching port name from a different page", async () => {
    const port = createPort(PORT_NAME, "https://example.test/sidepanel.html");
    const subscribe = vi.fn();
    const handleCommand = vi.fn();
    bindWorkerPort(port.port, Promise.resolve({
      subscribe, handleCommand, handleDebuggerEvent: vi.fn(), handleDebuggerDetach: vi.fn(),
    }), panelUrl);
    port.messages.emit({ type: "requestState" });
    await Promise.resolve();
    expect(subscribe).not.toHaveBeenCalled();
    expect(handleCommand).not.toHaveBeenCalled();
  });
});

type ChromeTabs = Parameters<typeof createTabsApi>[0];
type TabUpdatedListener = Parameters<ChromeTabs["onUpdated"]["addListener"]>[0];

class Registry<T extends (...args: never[]) => void> {
  private readonly listeners = new Set<T>();

  addListener(listener: T): void {
    this.listeners.add(listener);
  }

  removeListener(listener: T): void {
    this.listeners.delete(listener);
  }

  emit(...args: Parameters<T>): void {
    for (const listener of [...this.listeners]) {
      listener(...args);
    }
  }
}

// A tab as Chrome 145 and 158 hand it to an extension that holds only "debugger",
// "sidePanel" and "storage": no url, title, pendingUrl or favIconUrl.
function tabWithoutAddress(id: number, active: boolean) {
  return {
    active,
    audible: false,
    autoDiscardable: true,
    discarded: false,
    frozen: false,
    groupId: -1,
    height: 900,
    highlighted: active,
    id,
    incognito: false,
    index: id - 785,
    lastAccessed: 1765100000000,
    mutedInfo: { muted: false },
    pinned: false,
    selected: active,
    status: "complete",
    width: 1280,
    windowId: 7,
  };
}

// chrome.debugger.getTargets() for the same three tabs plus the extension's own worker.
function debuggerTargets(siteUrl = "https://shop.example/cart?step=2"): chrome.debugger.TargetInfo[] {
  return [
    {
      attached: true,
      id: "A732C9B1",
      title: "Service Worker chrome-extension://abcdefghijklmnopabcdefghijklmnop/assets/background.js",
      type: "worker",
      url: "chrome-extension://abcdefghijklmnopabcdefghijklmnop/assets/background.js",
    },
    { attached: false, id: "FB0446D2", tabId: 786, title: "Checkout", type: "page", url: siteUrl },
    { attached: false, id: "9073B5E3", tabId: 785, title: "about:blank", type: "page", url: "about:blank" },
    { attached: false, id: "EF480BF4", tabId: 787, title: "Stoplight", type: "page", url: panelUrl },
  ];
}

function createChromeTabs() {
  const openTabs = [tabWithoutAddress(785, false), tabWithoutAddress(786, true), tabWithoutAddress(787, false)];
  return {
    onActivated: new Registry<() => void>(),
    onUpdated: new Registry<TabUpdatedListener>(),
    get: vi.fn(async (tabId: number) => {
      const tab = openTabs.find((candidate) => candidate.id === tabId);
      if (!tab) throw new Error(`No tab with id: ${tabId}.`);
      return tab;
    }),
    query: vi.fn(async (queryInfo: chrome.tabs.QueryInfo) =>
      openTabs.filter((tab) => queryInfo.active === undefined || tab.active === queryInfo.active)),
  };
}

describe("createTabsApi", () => {
  it("reads the address and title Chrome leaves out of tabs results from the debugger's page list", async () => {
    const api = createTabsApi(createChromeTabs(), async () => debuggerTargets());

    expect(await api.query({ active: true, lastFocusedWindow: true })).toEqual([
      { id: 786, url: "https://shop.example/cart?step=2", title: "Checkout" },
    ]);
    expect(await api.query({ lastFocusedWindow: true })).toEqual([
      { id: 785, url: "about:blank", title: "about:blank" },
      { id: 786, url: "https://shop.example/cart?step=2", title: "Checkout" },
      { id: 787, url: panelUrl, title: "Stoplight" },
    ]);
    expect(await api.get(786)).toEqual({ id: 786, url: "https://shop.example/cart?step=2", title: "Checkout" });
  });

  it("keeps a text fragment exactly as Chrome lists it", async () => {
    const url = "https://example.com/help#:~:text=refund%20policy";
    const api = createTabsApi(createChromeTabs(), async () => debuggerTargets(url));

    expect((await api.get(786))?.url).toBe(url);
  });

  it("hides a user name and password that are part of the address", async () => {
    const api = createTabsApi(
      createChromeTabs(),
      async () => debuggerTargets("https://alice:secret@intranet.example/reports?id=7#top"),
    );

    const tab = await api.get(786);

    expect(tab?.url).toBe("https://intranet.example/reports?id=7#top");
    expect(JSON.stringify(await api.query({}))).not.toContain("secret");
  });

  it("leaves the address unknown when Chrome lists no page, or more than one, for the tab", async () => {
    const twoPages = [
      ...debuggerTargets(),
      { attached: false, id: "0C11D7A5", tabId: 786, title: "Next page", type: "page", url: "https://shop.example/pay" },
    ] satisfies chrome.debugger.TargetInfo[];
    const ambiguous = createTabsApi(createChromeTabs(), async () => twoPages);
    const workerOnly = createTabsApi(createChromeTabs(), async () => debuggerTargets().slice(0, 1));

    expect(await ambiguous.get(786)).toEqual({ id: 786 });
    expect(await workerOnly.query({ active: true })).toEqual([{ id: 786 }]);
  });

  it("reports a closed tab as gone, passes other failures on and skips the page list when no tab matched", async () => {
    const tabs = createChromeTabs();
    const listTargets = vi.fn(async () => debuggerTargets());
    const api = createTabsApi(tabs, listTargets);

    expect(await api.get(999)).toBeUndefined();
    tabs.query.mockResolvedValueOnce([]);
    expect(await api.query({ active: true })).toEqual([]);
    expect(listTargets).not.toHaveBeenCalled();
    tabs.get.mockRejectedValueOnce(new Error("Tabs cannot be queried right now."));
    await expect(api.get(786)).rejects.toThrow("Tabs cannot be queried right now.");
  });

  it("follows the active tab through the status changes Chrome still reports, until told to stop", () => {
    const tabs = createChromeTabs();
    const api = createTabsApi(tabs, async () => debuggerTargets());
    const onChange = vi.fn();

    const stop = api.watchActiveTab(onChange);
    // A navigation as Chrome reports it without "tabs": the new address is withheld,
    // and the title change that follows arrives as an empty change.
    tabs.onUpdated.emit(786, { status: "loading" }, tabWithoutAddress(786, true));
    tabs.onUpdated.emit(786, {}, tabWithoutAddress(786, true));
    tabs.onUpdated.emit(786, { status: "complete" }, tabWithoutAddress(786, true));
    expect(onChange).toHaveBeenCalledTimes(2);

    tabs.onUpdated.emit(785, { status: "complete" }, tabWithoutAddress(785, false));
    expect(onChange).toHaveBeenCalledTimes(2);

    tabs.onActivated.emit();
    expect(onChange).toHaveBeenCalledTimes(3);

    stop();
    tabs.onActivated.emit();
    tabs.onUpdated.emit(786, { status: "complete" }, tabWithoutAddress(786, true));
    expect(onChange).toHaveBeenCalledTimes(3);
  });
});
