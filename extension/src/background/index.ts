import { PORT_NAME, type PanelCommand, type WorkerEvent } from "../shared/types";
import { loadStoplightWasm } from "../shared/wasm";
import { StoplightController } from "./controller";

interface PortLike {
  name: string;
  sender?: Pick<chrome.runtime.MessageSender, "url">;
  postMessage(message: WorkerEvent): void;
  onMessage: {
    addListener(listener: (message: PanelCommand) => void): void;
  };
  onDisconnect: {
    addListener(listener: () => void): void;
  };
}

interface ControllerLike {
  subscribe(listener: (event: WorkerEvent) => void): () => void;
  handleCommand(command: PanelCommand): Promise<void>;
  handleDebuggerEvent(
    source: chrome.debugger.Debuggee,
    method: string,
    params: unknown,
  ): Promise<void>;
  handleDebuggerDetach(source: chrome.debugger.Debuggee, reason: string): Promise<void>;
}

if (canStartBackground()) {
  const controllerPromise = initializeController();

  chrome.runtime.onConnect.addListener((port) => {
    bindWorkerPort(port, controllerPromise, chrome.runtime.getURL("sidepanel.html"));
  });

  void controllerPromise
    .then((controller) => {
      chrome.debugger.onEvent.addListener((source, method, params) => {
        void controller.handleDebuggerEvent(source, method, params);
      });

      chrome.debugger.onDetach.addListener((source, reason) => {
        void controller.handleDebuggerDetach(source, String(reason));
      });
    })
    .catch((error) => {
      console.error("Stoplight background bootstrap failed.", error);
    });
}

export function bindWorkerPort(
  port: PortLike,
  controllerPromise: Promise<ControllerLike>,
  panelUrl: string,
): void {
  if (port.name !== PORT_NAME || port.sender?.url?.split(/[?#]/, 1)[0] !== panelUrl) {
    return;
  }

  let disconnected = false;
  let controller: ControllerLike | null = null;
  let unsubscribe: (() => void) | null = null;
  const queuedMessages: PanelCommand[] = [];

  port.onMessage.addListener((message) => {
    if (disconnected) return;
    if (controller) {
      void controller.handleCommand(message);
      return;
    }

    queuedMessages.push(message);
  });

  port.onDisconnect.addListener(() => {
    disconnected = true;
    unsubscribe?.();
    unsubscribe = null;
  });

  void controllerPromise
    .then((readyController) => {
      if (disconnected) {
        return;
      }

      controller = readyController;
      unsubscribe = readyController.subscribe((event) => {
        port.postMessage(event);
      });

      for (const message of queuedMessages) {
        void readyController.handleCommand(message);
      }
      queuedMessages.length = 0;
    })
    .catch((error) => {
      if (disconnected) {
        return;
      }

      port.postMessage({
        type: "error",
        message: toErrorMessage(error),
      });
    });
}

type TabRef = Pick<chrome.tabs.Tab, "id" | "active">;

type TabUpdate = Pick<chrome.tabs.OnUpdatedInfo, "status">;

interface ListenerRegistry<Listener> {
  addListener(listener: Listener): void;
  removeListener(listener: Listener): void;
}

interface ChromeTabsLike {
  get(tabId: number): Promise<TabRef>;
  query(queryInfo: chrome.tabs.QueryInfo): Promise<TabRef[]>;
  onActivated: ListenerRegistry<() => void>;
  onUpdated: ListenerRegistry<(tabId: number, change: TabUpdate, tab: TabRef) => void>;
}

type PageTarget = Pick<chrome.debugger.TargetInfo, "type" | "tabId" | "url" | "title">;

type DescribedTab = Pick<chrome.tabs.Tab, "id" | "url" | "title">;

// Stoplight holds neither "tabs" nor "activeTab", so Chrome leaves the address and
// title out of every chrome.tabs result and event. The "debugger" permission already
// lists each open page with both, and that list is the only place they are read from.
export function createTabsApi(
  tabs: ChromeTabsLike,
  listTargets: () => Promise<PageTarget[]>,
) {
  async function withAddresses(found: TabRef[]): Promise<DescribedTab[]> {
    if (!found.length) {
      return [];
    }

    const pages = (await listTargets()).filter((target) => target.type === "page");
    return found.map((tab) => {
      const matches = pages.filter((target) => target.tabId === tab.id);
      // Several pages for one tab would leave it unclear which one is on screen.
      if (typeof tab.id !== "number" || matches.length !== 1) {
        return { id: tab.id };
      }
      return { id: tab.id, url: withoutCredentials(matches[0].url), title: matches[0].title };
    });
  }

  return {
    async get(tabId: number): Promise<DescribedTab | undefined> {
      let tab: TabRef;
      try {
        tab = await tabs.get(tabId);
      } catch (error) {
        if (/no tab with id/i.test(toErrorMessage(error))) return undefined;
        throw error;
      }
      return (await withAddresses([tab]))[0];
    },
    async query(queryInfo: chrome.tabs.QueryInfo): Promise<DescribedTab[]> {
      return withAddresses(await tabs.query(queryInfo));
    },
    watchActiveTab(onChange: () => void): () => void {
      // Chrome reports a navigation to this extension only as a loading status change.
      const onUpdated = (_tabId: number, change: TabUpdate, tab: TabRef) => {
        if (tab.active && change.status) {
          onChange();
        }
      };
      tabs.onActivated.addListener(onChange);
      tabs.onUpdated.addListener(onUpdated);
      return () => {
        tabs.onActivated.removeListener(onChange);
        tabs.onUpdated.removeListener(onUpdated);
      };
    },
  };
}

// Chrome's address bar hides a user name and password that are part of an address.
// Do the same, so they are never shown in the panel or kept with the session.
function withoutCredentials(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password) {
      return url;
    }
    parsed.username = "";
    parsed.password = "";
    return parsed.href;
  } catch {
    return url;
  }
}

async function initializeController(): Promise<StoplightController> {
  const wasm = await loadStoplightWasm();
  const controller = new StoplightController({
    wasm,
    debuggerApi: {
      attach(target, requiredVersion) {
        return new Promise((resolve, reject) => {
          chrome.debugger.attach(target, requiredVersion, () => {
            const error = chrome.runtime.lastError;
            if (error) {
              reject(new Error(error.message));
              return;
            }
            resolve();
          });
        });
      },
      detach(target) {
        return new Promise((resolve, reject) => {
          chrome.debugger.detach(target, () => {
            const error = chrome.runtime.lastError;
            if (error) {
              reject(new Error(error.message));
              return;
            }
            resolve();
          });
        });
      },
      sendCommand(target, method, commandParams) {
        return new Promise((resolve, reject) => {
          chrome.debugger.sendCommand(target, method, commandParams, (result) => {
            const error = chrome.runtime.lastError;
            if (error) {
              reject(new Error(error.message));
              return;
            }
            resolve(result);
          });
        });
      },
    },
    tabsApi: createTabsApi(
      {
        get: (tabId) => chrome.tabs.get(tabId),
        query: (queryInfo) => chrome.tabs.query(queryInfo),
        onActivated: chrome.tabs.onActivated,
        onUpdated: chrome.tabs.onUpdated,
      },
      () => chrome.debugger.getTargets(),
    ),
    sessionStorage: {
      get(keys) {
        return new Promise((resolve, reject) => {
          chrome.storage.session.get(keys ?? null, (items) => {
            const error = chrome.runtime.lastError;
            if (error) {
              reject(new Error(error.message));
              return;
            }
            resolve(items);
          });
        });
      },
      set(items) {
        return new Promise((resolve, reject) => {
          chrome.storage.session.set(items, () => {
            const error = chrome.runtime.lastError;
            if (error) {
              reject(new Error(error.message));
              return;
            }
            resolve();
          });
        });
      },
    },
    localStorage: {
      get(keys) {
        return new Promise((resolve, reject) => {
          chrome.storage.local.get(keys ?? null, (items) => {
            const error = chrome.runtime.lastError;
            if (error) {
              reject(new Error(error.message));
              return;
            }
            resolve(items);
          });
        });
      },
      set(items) {
        return new Promise((resolve, reject) => {
          chrome.storage.local.set(items, () => {
            const error = chrome.runtime.lastError;
            if (error) {
              reject(new Error(error.message));
              return;
            }
            resolve();
          });
        });
      },
    },
  });

  await controller.hydrate();

  try {
    await new Promise<void>((resolve, reject) => {
      chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }, () => {
        const error = chrome.runtime.lastError;
        if (error) {
          reject(new Error(error.message));
          return;
        }
        resolve();
      });
    });
  } catch {
    // Leave panel behavior as-is if Chrome rejects the call.
  }

  return controller;
}

function canStartBackground(): boolean {
  return (
    typeof chrome !== "undefined" &&
    typeof chrome.runtime?.onConnect !== "undefined" &&
    typeof chrome.debugger?.onEvent !== "undefined" &&
    typeof chrome.debugger?.onDetach !== "undefined"
  );
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return typeof error === "string" ? error : "Unknown error";
}
