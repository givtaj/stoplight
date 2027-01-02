export type DebuggerStatus = "idle" | "arming" | "attached" | "detached" | "error";

export type RequestPhase =
  | "idle"
  | "arming"
  | "waiting"
  | "held"
  | "forwarded"
  | "detached"
  | "error";

export type ArmTargetStatus = "none" | "ready" | "unsupported";

export type ArmTargetSource = "activeTab" | "retainedTab" | "onlyWebsiteTab";

export interface ArmTargetSnapshot {
  tabId: number | null;
  tabUrl: string | null;
  tabTitle: string | null;
  origin: string | null;
  status: ArmTargetStatus;
  reason: string | null;
  source: ArmTargetSource | null;
  updatedAtMs: number;
}

export type EditableBodyKind =
  | "empty"
  | "json"
  | "formUrlEncoded"
  | "text"
  | "xml"
  | "multipart"
  | "binary"
  | "unknown";

export interface HeaderDraft {
  name: string;
  value: string;
}

export interface EditableBody {
  kind: EditableBodyKind;
  text: string;
  editable: boolean;
  captureStatus?: "complete" | "unavailable" | "truncated";
  encoding: string | null;
  reason: string | null;
  contentType: string | null;
}

export interface RequestRecord {
  id: string;
  networkId: string | null;
  origin: string | null;
  url: string;
  method: string;
  resourceType: string;
  headers: HeaderDraft[];
  headerText: string;
  /** Set when a header value is not valid UTF-8, so an edit would change it: why the headers are inspect-only. */
  headersReason?: string | null;
  body: EditableBody;
  createdAtMs: number;
}

export interface ContinueBuildInput {
  requestId: string;
  headers: HeaderDraft[];
  body: EditableBody;
}

export interface ContinueCommand {
  requestId: string;
  headers: HeaderDraft[];
  postDataBase64: string | null;
}

export interface NormalizeRequestInput {
  id: string;
  networkId: string | null;
  url: string;
  method: string;
  resourceType: string;
  headers: HeaderDraft[];
  postData: string | null;
  timestampMs: number;
}

export interface DecodeBodyInput {
  contentType: string | null;
  postData: string | null;
}

export interface ComputeDiffInput {
  originalHeaders: HeaderDraft[];
  editedHeaders: HeaderDraft[];
  originalBody: EditableBody;
  editedBody: EditableBody;
}

export interface RequestDiff {
  hasChanges: boolean;
  headersChanged: boolean;
  bodyChanged: boolean;
  changedHeaders: string[];
  summary: string;
}

export interface SessionState {
  tabId: number | null;
  tabUrl: string | null;
  tabTitle: string | null;
  armTarget: ArmTargetSnapshot;
  originAllowlist: string[];
  debuggerStatus: DebuggerStatus;
  requestPhase: RequestPhase;
  queue: RequestRecord[];
  detachedReason: string | null;
  lastError: string | null;
  lastForwardedAtMs: number | null;
  forwardedRequestCount: number;
  updatedAtMs: number;
}

export type SessionEvent =
  | {
      type: "updateArmTarget";
      armTarget: ArmTargetSnapshot;
      timestampMs: number;
    }
  | {
      type: "beginArmSession";
      tabId: number;
      tabUrl: string | null;
      tabTitle: string | null;
      originAllowlist: string[];
      timestampMs: number;
    }
  | {
      type: "armSession";
      timestampMs: number;
    }
  | {
      type: "updateAllowlist";
      originAllowlist: string[];
      timestampMs: number;
    }
  | {
      type: "queueRequest";
      request: RequestRecord;
      timestampMs: number;
    }
  | {
      type: "continueRequest";
      requestId: string;
      timestampMs: number;
    }
  | {
      type: "continueAll";
      requestIds: string[];
      timestampMs: number;
    }
  | {
      type: "discardRequests";
      requestIds: string[];
      timestampMs: number;
    }
  | {
      type: "setResourceType";
      networkId: string;
      resourceType: string;
      timestampMs: number;
    }
  | {
      type: "debuggerDetached";
      reason: string;
      timestampMs: number;
    }
  | {
      type: "debuggerError";
      message: string;
      timestampMs: number;
    }
  | {
      type: "reset";
      timestampMs: number;
    }
  | {
      type: "rehydrate";
      state: SessionState;
    };

export interface StoplightPreferences {
  allowlistsByOrigin: Record<string, string[]>;
  /** "Also hold reads (GET, HEAD)". Missing, as saved before the switch existed, means off. */
  holdReads?: boolean;
}

export type PanelCommand =
  | { type: "requestState" }
  | { type: "armActiveTab"; expectedTabId?: number | null; expectedTabUrl?: string | null }
  | { type: "detach" }
  | { type: "continueUnchanged"; requestId: string }
  | {
      type: "continueRequest";
      requestId: string;
      headerText: string;
      bodyText: string;
    }
  | { type: "continueAll" }
  | { type: "updateAllowlist"; origins: string[]; siteOrigin?: string | null }
  | { type: "setHoldReads"; holdReads: boolean };

/** Why a request to an allowlisted origin went out without being held. */
export type UnheldReason = "serviceWorker" | "notIntercepted";

/**
 * Traffic in the armed tab that Stoplight could not hold. Kept apart from the
 * session state because it describes the browser, not the queue.
 */
export interface InterceptionNotice {
  unheldCount: number;
  /** The armed tab's pages bypass their service worker, so their requests can be held. */
  serviceWorkerBypassed: boolean;
  lastUnheld: { method: string; url: string; reason: UnheldReason } | null;
  /** Kinds of traffic this Chrome would not let Stoplight hold for the armed tab. */
  unavailable: Array<"serviceWorkerBypass" | "childFrames">;
}

export const EMPTY_INTERCEPTION_NOTICE: InterceptionNotice = {
  unheldCount: 0,
  serviceWorkerBypassed: false,
  lastUnheld: null,
  unavailable: [],
};

export type WorkerEvent =
  | { type: "state"; state: SessionState }
  | { type: "interception"; notice: InterceptionNotice }
  | { type: "holdReads"; holdReads: boolean }
  | { type: "error"; message: string };

export const PORT_NAME = "stoplight-panel";
export const SESSION_STORAGE_KEY = "stoplight.sessionState";
export const PREFERENCES_STORAGE_KEY = "stoplight.preferences";

export const EMPTY_SESSION_STATE: SessionState = {
  tabId: null,
  tabUrl: null,
  tabTitle: null,
  armTarget: {
    tabId: null,
    tabUrl: null,
    tabTitle: null,
    origin: null,
    status: "none",
    reason: "Open an http:// or https:// tab before arming Stoplight.",
    source: null,
    updatedAtMs: 0,
  },
  originAllowlist: [],
  debuggerStatus: "idle",
  requestPhase: "idle",
  queue: [],
  detachedReason: null,
  lastError: null,
  lastForwardedAtMs: null,
  forwardedRequestCount: 0,
  updatedAtMs: 0,
};
