import "./styles.css";

import { EMPTY_INTERCEPTION_NOTICE, EMPTY_SESSION_STATE, PORT_NAME, type InterceptionNotice, type PanelCommand, type RequestDiff, type RequestRecord, type SessionState, type WorkerEvent } from "../shared/types";
import { allowlistSiteOrigin, formatJsonBody, isBodyEdited, normalizeNewlines, parseHeaderText, parseOriginList, requestPathLabel } from "../shared/utils";
import { loadStoplightWasm, type StoplightWasmApi } from "../shared/wasm";
import { isExampleNote, NOTES_EXAMPLE_PAGE } from "../shared/example";

type DraftState = {
  headerText: string;
  bodyText: string;
  // Whether the draft differs from its request. Kept here so the queue needs no diff per row.
  edited: boolean;
};

// The panel selects the next held request as soon as one is sent. A second press
// of the same Continue button this soon after is the tail of a double click or a
// held key, not a decision about the request that just moved under it.
const CONTINUE_GUARD_MS = 700;
// A click made while the worker restarts is replayed, unless it has gone stale.
const QUEUED_COMMAND_TTL_MS = 5_000;
const MISSING_REQUEST_HELP =
  "https://github.com/givtaj/stoplight/blob/master/docs/request-support.md#why-is-my-request-missing";
const LOST_CONTACT_MESSAGE =
  "The side panel lost contact with the background worker. Retrying automatically. Reload the extension if this persists.";

const root = document.querySelector<HTMLDivElement>("#app");
if (!root) {
  throw new Error("Missing app root.");
}
const appRoot = root;

// All artwork is packaged with the panel. Keep request data out of SVG markup.
const signal = `
  <div class="signal" aria-hidden="true">
    <svg viewBox="0 0 360 96" preserveAspectRatio="none">
      <g class="inbound">
        <path d="M0 48H164M0 48Q50 12 95 48T175 48M0 48Q50 84 95 48T175 48"/>
        <path d="M0 34Q70 76 132 48T170 48M0 62Q70 20 132 48T170 48M0 48Q70 10 165 48M0 48Q70 86 165 48"/>
        <circle cx="70" cy="48" r="2"/><circle cx="97" cy="36" r="1.5"/><circle cx="55" cy="65" r="1"/>
      </g>
      <path class="outbound" d="M196 48H360"/>
    </svg>
    <div class="gate"></div>
  </div>`;

appRoot.innerHTML = `
  <div class="shell">
    <header class="masthead">
      <div class="masthead-row">
        <div class="brand">
          <img class="signal-mark" src="assets/stoplight-32.png" srcset="assets/stoplight-48.png 1.5x, assets/stoplight-128.png 4x" width="32" height="32" alt="">
          <h1>Stoplight</h1>
        </div>
        <div class="session-controls">
          <span id="status-pill" class="status-pill idle" role="status" aria-label="Debugger status">idle</span>
          <button id="detach-button" class="button secondary" disabled>Detach</button>
        </div>
      </div>
      <p id="session-exit-hint" class="hint session-exit-hint" hidden></p>
    </header>

    <div class="welcome" hidden>
      ${signal}
      <h2>Pause<span>.</span> Edit<span>.</span> Send<span>.</span></h2>
      <p>Inspect and edit outgoing Fetch and XHR requests from one Chrome tab.</p>
    </div>

    <section class="target-panel" aria-labelledby="target-label">
      <div class="section-top">
        <h2 id="target-label" class="section-label">
          <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="16" rx="3"/><path d="M2 9h20M6 6.5h1"/></svg>
          <span>Arm target</span>
        </h2>
        <span id="arm-target-status" class="target-status none">none</span>
      </div>
      <h3 id="arm-target-title" class="target-title">No target selected</h3>
      <p id="arm-target-url" class="target-url"></p>
      <div id="session-context" class="session-context" hidden>
        <span class="section-label">Session tab</span>
        <strong id="tab-title">No tab armed</strong>
        <span id="tab-url"></span>
      </div>
      <div class="target-actions">
        <button id="arm-button" class="button primary"><span class="arm-icon" aria-hidden="true"></span><span id="arm-button-label">Arm Current Tab</span></button>
      </div>
      <p id="arm-hint" class="hint" hidden>Chrome shows a debugger notice while armed.</p>
      <p id="panel-close-hint" class="hint session-hints" hidden>Closing this panel keeps interception active.<span id="service-worker-hint" hidden> Service workers are skipped until you detach.</span></p>
      <div id="banner" class="banner hidden" role="alert"></div>
      <details id="origin-settings" class="disclosure origin-settings">
        <summary><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/></svg>Origin allowlist <span id="allowlist-count" class="origin-count">0 origins</span></summary>
        <div class="settings-fields">
          <label for="allowlist-input">Allowed origins</label>
          <textarea id="allowlist-input" aria-describedby="allowlist-help" rows="2" spellcheck="false"></textarea>
          <p id="allowlist-help" class="hint">Enter one origin per line. Include the API origin if it differs from the page.</p>
          <p id="allowlist-site" class="hint"></p>
          <button id="save-allowlist-button" class="button secondary">Save Allowlist</button>
        </div>
      </details>
    </section>

    <main class="workspace">
      <section class="panel queue-panel" aria-labelledby="queue-heading">
        <div class="panel-head">
          <div class="heading-group">
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m3 7 9-5 9 5-9 5ZM3 12l9 5 9-5M3 17l9 5 9-5"/></svg>
            <h2 id="queue-heading">Queue</h2>
            <span id="paused-count" class="count">0</span>
          </div>
          <button id="play-all-button" class="button batch" aria-describedby="queue-hint">Play All Originals</button>
        </div>
        <div class="phase">
          ${signal}
          <div class="phase-copy">
            <span id="request-phase" class="phase-label" role="status">idle</span>
            <span id="phase-detail"></span>
          </div>
        </div>
        <div id="interception-notice" class="notice interception-notice" hidden></div>
        <p id="example-receipt" class="example-receipt" role="status" hidden></p>
        <div id="queue-list" class="queue-list"></div>
        <p id="queue-hint" class="hint queue-hint" hidden>Play All sends originals in order and discards drafts.</p>
      </section>

      <section class="panel detail-panel" aria-label="Request detail" hidden>
        <div class="detail-head">
          <h2 id="detail-title">Select a paused request</h2>
          <div id="detail-meta" class="detail-meta"></div>
        </div>
        <p id="preflight-hint" class="notice" hidden></p>
        <div class="editors">
          <div id="payload-field">
            <div class="editor-bar">
              <label class="editor-caption" for="body-editor">Body payload</label>
              <button id="compare-button" class="text-button" aria-expanded="false" aria-controls="comparison">Compare</button>
              <button id="restore-body-button" class="text-button" aria-label="Restore original body" disabled>Restore</button>
            </div>
            <div class="body-pair">
              <div id="comparison" hidden>
                <span class="version-label">Original</span>
                <pre id="original-body" tabindex="0" aria-label="Original body"></pre>
              </div>
              <div>
                <span class="version-label">Draft</span>
                <textarea id="body-editor" aria-describedby="body-hint" rows="4" autocomplete="off" spellcheck="false"></textarea>
              </div>
            </div>
          </div>
          <p id="body-hint" class="hint"></p>
          <details id="header-settings" class="disclosure header-settings">
            <summary>Raw headers</summary>
            <textarea id="headers-editor" aria-label="Raw headers" rows="4" autocomplete="off" spellcheck="false"></textarea>
          </details>
          <p id="diff-summary" class="diff-summary">No request selected.</p>
          <label id="example-confirm-label" class="example-confirm" hidden>
            <input id="example-confirm" type="checkbox">
            Show the received title from the practice page’s POST reply
          </label>
        </div>
        <div class="detail-actions">
          <button id="continue-unchanged-button" class="button secondary">Continue Unchanged</button>
          <button id="continue-edited-button" class="button primary">Continue Edited</button>
        </div>
      </section>
    </main>
    <details class="disclosure example-guide">
      <summary>Try an example edit</summary>
      <ol>
        <li>Open the <a href="${NOTES_EXAMPLE_PAGE}" target="_blank" rel="noopener noreferrer">practice page</a>. In Stoplight, check the target and choose <strong>Arm Current Tab</strong>.</li>
        <li>On the page, choose <strong>Add note</strong>. In Stoplight’s <strong>Body payload</strong>, change only <code>Red light</code> to <code>Green light</code>.</li>
        <li>Choose <strong>Continue Edited</strong>. The page shows what it sent and what the server received. Then choose <strong>Detach</strong>.</li>
      </ol>
    </details>
    <label class="hold-reads"><input id="hold-reads" type="checkbox"> Also hold reads (GET, HEAD)</label>
  </div>
`;

const refs = {
  shell: query<HTMLElement>(".shell"),
  welcome: query<HTMLElement>(".welcome"),
  targetLabel: query<HTMLSpanElement>("#target-label span"),
  armHint: query<HTMLParagraphElement>("#arm-hint"),
  compareButton: query<HTMLButtonElement>("#compare-button"),
  comparison: query<HTMLElement>("#comparison"),
  originalBody: query<HTMLElement>("#original-body"),
  restoreBodyButton: query<HTMLButtonElement>("#restore-body-button"),
  armButton: query<HTMLButtonElement>("#arm-button"),
  armButtonLabel: query<HTMLSpanElement>("#arm-button-label"),
  detachButton: query<HTMLButtonElement>("#detach-button"),
  sessionExitHint: query<HTMLParagraphElement>("#session-exit-hint"),
  panelCloseHint: query<HTMLParagraphElement>("#panel-close-hint"),
  saveAllowlistButton: query<HTMLButtonElement>("#save-allowlist-button"),
  holdReads: query<HTMLInputElement>("#hold-reads"),
  playAllButton: query<HTMLButtonElement>("#play-all-button"),
  sessionContext: query<HTMLElement>("#session-context"),
  detailPanel: query<HTMLElement>(".detail-panel"),
  exampleConfirmLabel: query<HTMLLabelElement>("#example-confirm-label"),
  exampleConfirm: query<HTMLInputElement>("#example-confirm"),
  exampleReceipt: query<HTMLParagraphElement>("#example-receipt"),
  interceptionNotice: query<HTMLDivElement>("#interception-notice"),
  serviceWorkerHint: query<HTMLSpanElement>("#service-worker-hint"),
  queueHint: query<HTMLElement>("#queue-hint"),
  payloadField: query<HTMLElement>("#payload-field"),
  headerSettings: query<HTMLElement>("#header-settings"),
  tabTitle: query<HTMLElement>("#tab-title"),
  tabUrl: query<HTMLElement>("#tab-url"),
  armTargetTitle: query<HTMLElement>("#arm-target-title"),
  armTargetUrl: query<HTMLElement>("#arm-target-url"),
  armTargetStatus: query<HTMLSpanElement>("#arm-target-status"),
  pausedCount: query<HTMLElement>("#paused-count"),
  requestPhase: query<HTMLElement>("#request-phase"),
  phaseDetail: query<HTMLElement>("#phase-detail"),
  allowlistCount: query<HTMLElement>("#allowlist-count"),
  allowlistInput: query<HTMLTextAreaElement>("#allowlist-input"),
  allowlistSite: query<HTMLParagraphElement>("#allowlist-site"),
  queueList: query<HTMLDivElement>("#queue-list"),
  detailTitle: query<HTMLElement>("#detail-title"),
  detailMeta: query<HTMLDivElement>("#detail-meta"),
  preflightHint: query<HTMLParagraphElement>("#preflight-hint"),
  diffSummary: query<HTMLParagraphElement>("#diff-summary"),
  headersEditor: query<HTMLTextAreaElement>("#headers-editor"),
  bodyEditor: query<HTMLTextAreaElement>("#body-editor"),
  bodyHint: query<HTMLParagraphElement>("#body-hint"),
  continueUnchangedButton: query<HTMLButtonElement>("#continue-unchanged-button"),
  continueEditedButton: query<HTMLButtonElement>("#continue-edited-button"),
  statusPill: query<HTMLSpanElement>("#status-pill"),
  banner: query<HTMLDivElement>("#banner"),
};

let wasmApi: StoplightWasmApi | null = null;
let state: SessionState = EMPTY_SESSION_STATE;
let interceptionNotice: InterceptionNotice = EMPTY_INTERCEPTION_NOTICE;
let selectedRequestId: string | null = null;
let shownRequestId: string | null = null;
let comparisonId: string | null = null;
let confirmableRequestId: string | null = null;
let expectedReceipt: { requestId: string; tabId: number } | null = null;
const drafts = new Map<string, DraftState>();
let port: chrome.runtime.Port | null = null;
let reconnectTimerId: number | null = null;
let reconnectAttempts = 0;
// An error stays on screen until the user acts again. A connection notice stays
// until the worker answers again. A state update alone clears neither.
let errorMessage: string | null = null;
let connectionMessage: string | null = null;
const queuedCommands: Array<{ command: PanelCommand; atMs: number }> = [];
let lastContinue: { button: EventTarget | null; atMs: number } | null = null;
let shownAllowlistSite: string | null = null;

connectPort();

void loadStoplightWasm()
  .then((api) => {
    wasmApi = api;
    render();
  })
  .catch((error: unknown) => {
    showBanner(error instanceof Error ? error.message : "Failed to load the Rust/WASM core.");
  });

refs.armButton.addEventListener("click", () =>
  send({ type: "armActiveTab", expectedTabId: state.armTarget.tabId, expectedTabUrl: state.armTarget.tabUrl }),
);
refs.detachButton.addEventListener("click", () => send({ type: "detach" }));
refs.saveAllowlistButton.addEventListener("click", () => {
  const siteOrigin = allowlistSiteOrigin(state);
  if (!siteOrigin) {
    showBanner("Allowlist not saved. Open the website tab this list is for, then save again.");
    return;
  }
  const { origins, invalid } = parseOriginList(refs.allowlistInput.value);
  if (invalid.length) {
    const named = invalid.map((entry) => `“${entry}”`).join(", ");
    showBanner(`Allowlist not saved. ${named} ${invalid.length === 1 ? "is not a valid origin" : "are not valid origins"}. Enter each origin in full, such as https://api.example.com.`);
    // Keep what was typed on screen, with the cursor back in it, so it can be corrected.
    refs.allowlistInput.focus();
    return;
  }
  send({ type: "updateAllowlist", origins, siteOrigin });
});
refs.holdReads.addEventListener("change", () => send({ type: "setHoldReads", holdReads: refs.holdReads.checked }));
refs.playAllButton.addEventListener("click", () => send({ type: "continueAll" }));
refs.continueUnchangedButton.addEventListener("click", (event) => {
  if (!selectedRequestId || isDoubleClickTail(event)) {
    return;
  }
  send({ type: "continueUnchanged", requestId: selectedRequestId });
});
refs.continueEditedButton.addEventListener("click", (event) => {
  const request = getSelectedRequest();
  if (!request || !canContinueEdited(request) || isDoubleClickTail(event)) {
    return;
  }

  const draft = ensureDraft(request);
  const confirmExample = refs.exampleConfirm.checked && confirmableRequestId === request.id;
  if (confirmExample && state.tabId !== null) {
    expectedReceipt = { requestId: request.id, tabId: state.tabId };
    refs.exampleReceipt.textContent = "Waiting for the practice page’s reply to the note POST…";
    refs.exampleReceipt.hidden = false;
  }
  send({
    type: "continueRequest",
    requestId: request.id,
    headerText: draft.headerText,
    bodyText: draft.bodyText,
    confirmExample,
  });
});

refs.queueList.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return;
  }

  const requestButton = target.closest<HTMLButtonElement>("[data-request-id]");
  if (!requestButton) {
    return;
  }

  selectedRequestId = requestButton.dataset.requestId ?? null;
  // The user chose this request, so the next Continue click is deliberate.
  lastContinue = null;
  render();
});

refs.headerSettings.addEventListener("input", () => {
  const request = getSelectedRequest();
  if (!request) {
    return;
  }
  ensureDraft(request).headerText = refs.headersEditor.value;
  renderDiff(request);
  renderRequestPhase();
});

// Comparison is local to the selected request. Never insert captured text as HTML.
function showComparison(request: RequestRecord | null): void {
  comparisonId = request?.id ?? null;
  refs.comparison.hidden = !request;
  refs.compareButton.setAttribute("aria-expanded", String(Boolean(request)));
  refs.compareButton.textContent = request ? "Hide original" : "Compare";
  refs.originalBody.textContent = request?.body.text ?? "";
  refs.originalBody.scrollTop = 0;
}

refs.compareButton.addEventListener("click", () => {
  const request = getSelectedRequest();
  if (request && canEditBody(request)) {
    showComparison(comparisonId === request.id ? null : request);
  }
});

refs.restoreBodyButton.addEventListener("click", () => {
  const request = getSelectedRequest();
  if (!request || !canEditBody(request)) return;

  // Restore only the payload. Header edits belong to the same draft.
  refs.bodyEditor.value = formatJsonBody(request.body);
  updateBodyDraft(request);
  refs.bodyEditor.focus();
});

refs.payloadField.addEventListener("input", () => {
  const request = getSelectedRequest();
  if (request) updateBodyDraft(request);
});

function updateBodyDraft(request: RequestRecord): void {
  ensureDraft(request).bodyText = refs.bodyEditor.value;
  renderDiff(request);
  renderRequestPhase();
}

window.addEventListener("focus", () => send({ type: "requestState" }));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    send({ type: "requestState" });
  }
});

render();

function connectPort(): void {
  clearReconnectTimer();

  try {
    const nextPort = chrome.runtime.connect({ name: PORT_NAME });
    port = nextPort;

    nextPort.onMessage.addListener((event: WorkerEvent) => {
      if (port !== nextPort) {
        return;
      }

      if (event.type === "state") {
        reconnectAttempts = 0;
        state = event.state;
        if (expectedReceipt && (state.tabId !== expectedReceipt.tabId || state.debuggerStatus === "detached")) {
          clearExampleReceipt();
        }
        reconcileDrafts();
        connectionMessage = null;
        renderBanner();
        render();
        return;
      }

      if (event.type === "interception") {
        interceptionNotice = event.notice;
        renderInterceptionNotice();
        return;
      }

      if (event.type === "holdReads") {
        refs.holdReads.checked = event.holdReads;
        return;
      }

      if (event.type === "exampleReceipt") {
        if (expectedReceipt?.requestId === event.requestId && expectedReceipt.tabId === event.tabId) {
          refs.exampleReceipt.textContent = event.title === null
            ? "Received title unavailable. Check the result on the practice page."
            : `The practice page’s server received “${event.title}” (POST /api/notes · HTTP 201).`;
        }
        return;
      }

      if (state.queue.some((request) => request.id === expectedReceipt?.requestId)) clearExampleReceipt();
      showBanner(event.message);
    });

    nextPort.onDisconnect.addListener(() => {
      if (port !== nextPort) {
        return;
      }

      port = null;
      scheduleReconnect();
    });

    send({ type: "requestState" });
    for (const { command, atMs } of queuedCommands.splice(0)) {
      if (performance.now() - atMs < QUEUED_COMMAND_TTL_MS) {
        send(command, atMs);
      }
    }
  } catch (error) {
    port = null;
    scheduleReconnect(error instanceof Error ? error.message : null);
  }
}

function scheduleReconnect(message?: string | null): void {
  clearExampleReceipt();
  if (reconnectTimerId !== null) {
    return;
  }

  // Chrome stops an idle worker after about 30 seconds. With nothing armed there
  // is nothing to lose, so reconnect quietly and speak up only if that fails.
  const armed = state.debuggerStatus !== "idle" && state.debuggerStatus !== "detached";
  if (message || armed || reconnectAttempts > 0) {
    connectionMessage = message ?? LOST_CONTACT_MESSAGE;
    renderBanner();
  }

  const delayMs = reconnectDelayMs(reconnectAttempts);
  reconnectAttempts += 1;
  reconnectTimerId = window.setTimeout(() => {
    reconnectTimerId = null;
    connectPort();
  }, delayMs);
}

function render(): void {
  refs.tabTitle.textContent = state.tabTitle ?? "No tab armed";
  refs.tabUrl.textContent =
    state.tabUrl ??
    "Click the toolbar action on the page you want to inspect, then arm the tab.";
  refs.pausedCount.textContent = String(state.queue.length);
  renderArmTarget();
  renderInterceptionNotice();
  const sameTab = state.tabId !== null && state.tabId === state.armTarget.tabId;
  const hasSession = state.tabId !== null && state.debuggerStatus !== "idle" && state.debuggerStatus !== "detached";
  const attachedHere = state.debuggerStatus === "attached" && sameTab;
  const switching = hasSession && !sameTab && state.armTarget.status === "ready";
  refs.welcome.hidden = state.debuggerStatus !== "idle" || state.armTarget.status !== "ready";
  refs.armHint.hidden = hasSession || state.armTarget.status !== "ready";
  refs.targetLabel.textContent = attachedHere ? "Session tab" : "Arm target";
  refs.shell.classList.toggle("armed-here", attachedHere);
  refs.sessionContext.hidden = state.tabId === null || (sameTab && state.tabUrl === state.armTarget.tabUrl);
  refs.armButtonLabel.textContent = attachedHere ? "Armed" : switching ? "Switch to this tab" : "Arm Current Tab";
  refs.armButton.classList.toggle("primary", !attachedHere);
  refs.armButton.classList.toggle("secondary", attachedHere);
  refs.allowlistCount.textContent = `${state.originAllowlist.length} origin${state.originAllowlist.length === 1 ? "" : "s"}`;
  refs.statusPill.textContent = state.debuggerStatus;
  refs.statusPill.className = `status-pill ${state.debuggerStatus}`;

  refs.armButton.disabled = attachedHere || state.debuggerStatus === "arming" || state.armTarget.status !== "ready";
  refs.detachButton.disabled = !hasSession;
  refs.playAllButton.disabled = state.queue.length === 0;
  const heldOnExit = hasSession && state.queue.length > 0;
  refs.sessionExitHint.hidden = !heldOnExit;
  refs.sessionExitHint.textContent = switching
    ? "Switching or detaching may send originals and discards drafts."
    : "Detaching may send originals and discards drafts.";
  refs.panelCloseHint.hidden = state.debuggerStatus !== "attached";
  setExitDescription(refs.armButton, heldOnExit && !refs.armButton.disabled);
  setExitDescription(refs.detachButton, heldOnExit);

  // Typing is left alone while the box has focus, unless the list on screen now
  // belongs to another site: a draft must not be saved under a site it was not written for.
  const allowlistSite = allowlistSiteOrigin(state);
  if (allowlistSite !== shownAllowlistSite || document.activeElement !== refs.allowlistInput) {
    refs.allowlistInput.value = state.originAllowlist.join("\n");
  }
  shownAllowlistSite = allowlistSite;
  refs.allowlistSite.textContent = allowlistSite
    ? `Saved for pages on ${allowlistSite}.`
    : "Open a website tab to save a list for its site.";

  renderQueue();
  renderDetail();
  renderRequestPhase();
}

function renderQueue(): void {
  const focusedId = document.activeElement instanceof HTMLButtonElement
    ? document.activeElement.dataset.requestId
    : undefined;
  refs.queueHint.hidden = state.queue.length === 0;
  refs.queueList.innerHTML = state.queue.length
    ? state.queue
        .map((request) => {
          const selected = request.id === selectedRequestId;
          const mark = corsPreflightMethod(request) ? "CORS preflight" : drafts.get(request.id)?.edited ? "Edited" : null;
          const kind = request.body.kind === "empty" && request.body.captureStatus === "unavailable"
            ? "No preview"
            : request.body.kind;
          return `
            <button class="queue-item" aria-pressed="${selected}" data-request-id="${escapeHtml(request.id)}">
              <span class="method-pill">${escapeHtml(request.method)}</span>
              <span class="queue-description">
                <strong>${escapeHtml(requestPathLabel(request.url))}</strong>
                <span class="queue-origin">${escapeHtml(request.origin ?? "Unknown origin")}</span>
              </span>
              <span class="queue-format">
                <span class="kind${mark ? " mark" : ""}">${mark ?? escapeHtml(kind)}</span>
                <span class="transport">${escapeHtml(request.resourceType)}</span>
              </span>
            </button>
          `;
        })
        .join("")
    : "";
  if (focusedId) {
    refs.queueList.querySelector<HTMLButtonElement>(`[data-request-id="${CSS.escape(focusedId)}"]`)?.focus({ preventScroll: true });
  }
}

function renderArmTarget(): void {
  refs.armTargetTitle.textContent = state.armTarget.tabTitle ?? "No supported target";
  refs.armTargetUrl.textContent =
    state.armTarget.tabUrl ??
    state.armTarget.reason ??
    "Open an http:// or https:// tab before arming Stoplight.";
  refs.armTargetStatus.textContent = state.armTarget.status;
  refs.armTargetStatus.className = `target-status ${state.armTarget.status}`;
}

function setExitDescription(button: HTMLButtonElement, showWarning: boolean): void {
  if (showWarning) {
    button.setAttribute("aria-describedby", refs.sessionExitHint.id);
  } else {
    button.removeAttribute("aria-describedby");
  }
}

function renderRequestPhase(): void {
  const phase = requestPhaseView();
  refs.shell.dataset.phase = state.queue.length && state.debuggerStatus === "attached" ? "held" : state.requestPhase;
  if (refs.requestPhase.textContent !== phase.label) refs.requestPhase.textContent = phase.label;
  refs.requestPhase.className = `phase-label phase-${phase.tone}`;
  refs.phaseDetail.textContent = phase.detail;
}

/** Puts a new copy in the field's place, with the size the user gave the field. */
function renewField(field: HTMLTextAreaElement): HTMLTextAreaElement {
  const fresh = field.cloneNode() as HTMLTextAreaElement;
  field.replaceWith(fresh);
  return fresh;
}

function renderDetail(): void {
  const request = getSelectedRequest();
  // Each request gets its own text fields. They stay while it is on screen.
  if (shownRequestId !== selectedRequestId) {
    shownRequestId = selectedRequestId;
    refs.headersEditor = renewField(refs.headersEditor);
    refs.bodyEditor = renewField(refs.bodyEditor);
  }
  if (comparisonId !== null && (!request || comparisonId !== request.id || !canEditBody(request))) {
    showComparison(null);
  }
  const exampleId = request && isExampleNote(state.tabUrl, request) ? request.id : null;
  if (exampleId !== confirmableRequestId) {
    refs.exampleConfirm.checked = false;
    confirmableRequestId = exampleId;
    if (exampleId && expectedReceipt?.requestId !== exampleId) clearExampleReceipt();
  }
  refs.exampleConfirmLabel.hidden = !exampleId;
  refs.detailPanel.hidden = !request;
  const preflightMethod = request && corsPreflightMethod(request);
  refs.preflightHint.hidden = !preflightMethod;
  const afterPreflight = preflightMethod === "GET" || preflightMethod === "HEAD"
    ? `the ${preflightMethod} goes out at once unless Also hold reads is on.`
    : "look for that request in the queue.";
  refs.preflightHint.textContent = preflightMethod
    ? `CORS preflight. Choose Continue Unchanged to check whether the server allows ${preflightMethod}. If it does, ${afterPreflight}`
    : "";
  if (!request) {
    refs.detailTitle.textContent = "Select a paused request";
    refs.detailMeta.innerHTML = `<div class="empty-state">No paused request is selected.</div>`;
    refs.headersEditor.value = "";
    refs.bodyEditor.value = "";
    refs.headersEditor.readOnly = true;
    refs.bodyEditor.readOnly = true;
    refs.bodyHint.textContent = "";
    refs.continueUnchangedButton.disabled = true;
    refs.continueEditedButton.disabled = true;
    refs.diffSummary.textContent = "No request selected.";
    return;
  }

  const draft = ensureDraft(request);
  refs.detailTitle.textContent = requestPathLabel(request.url);
  const { body } = request;
  const bodyEditable = canEditBody(request);
  const headersEditable = canEditHeaders(request);
  const unavailable = body.captureStatus === "unavailable";
  const unavailableEmpty = unavailable && body.kind === "empty";
  refs.detailMeta.innerHTML = `
    <span class="meta-pill">${escapeHtml(request.method)}</span>
    <span class="meta-pill">${escapeHtml(request.resourceType)}</span>
    ${unavailableEmpty ? "" : `<span class="meta-pill">${escapeHtml(body.kind)}</span>`}
    <span class="detail-origin">${escapeHtml(request.origin ?? "Unknown origin")}</span>
  `;
  refs.payloadField.hidden = !bodyEditable && !body.text && (unavailable || Boolean(preflightMethod));
  // Read-only, not disabled: the keyboard can still reach, select and copy the text.
  refs.headersEditor.readOnly = !headersEditable;
  refs.compareButton.hidden = !bodyEditable;
  refs.restoreBodyButton.hidden = !bodyEditable;
  refs.bodyEditor.readOnly = !bodyEditable;
  refs.headersEditor.value = draft.headerText;
  refs.bodyEditor.value = draft.bodyText;
  refs.bodyHint.textContent = bodyEditable ? "" : body.reason ?? "This body is inspect-only.";
  if (unavailableEmpty) {
    refs.bodyHint.textContent = "Body preview unavailable.";
  } else if (unavailable) {
    refs.bodyHint.textContent += " Body preview unavailable.";
  } else if (body.captureStatus === "truncated") {
    refs.bodyHint.textContent += " Body preview is truncated.";
  }
  if (!bodyEditable) {
    refs.bodyHint.textContent += headersEditable
      ? " Headers can still be edited."
      : " Continue Unchanged forwards the original request.";
  }
  refs.bodyHint.hidden = bodyEditable || (refs.payloadField.hidden && !unavailable);
  refs.continueUnchangedButton.disabled = false;

  renderDiff(request);
}

// Chrome writes a CORS preflight itself, so the panel only offers to send it as it is.
function canEditBody(request: RequestRecord): boolean {
  return request.body.editable && !corsPreflightMethod(request);
}

// Headers stay editable when the body is inspect-only. Without a header preview
// there is nothing safe to edit.
function canEditHeaders(request: RequestRecord): boolean {
  return request.headers.length > 0 && !corsPreflightMethod(request);
}

function canContinueEdited(request: RequestRecord): boolean {
  return canEditBody(request)
    || (canEditHeaders(request) && Boolean(computeDraftDiff(request)?.headersChanged));
}

// Scripted clicks (isTrusted false) cannot be a user's double click.
function isDoubleClickTail(event: MouseEvent): boolean {
  const now = performance.now();
  const button = event.currentTarget;
  if (event.isTrusted && lastContinue?.button === button && now - lastContinue.atMs < CONTINUE_GUARD_MS) {
    return true;
  }
  lastContinue = { button, atMs: now };
  return false;
}

function corsPreflightMethod(request: RequestRecord): string | null {
  if (request.method !== "OPTIONS") {
    return null;
  }
  const header = request.headers.find(({ name }) => name.toLowerCase() === "access-control-request-method");
  return header?.value.trim() || null;
}

function renderDiff(request: RequestRecord): void {
  const diff = computeDraftDiff(request);
  const bodyChanged = isBodyEdited(refs.bodyEditor.value, request.body);
  refs.restoreBodyButton.disabled = !canEditBody(request) || !bodyChanged;
  refs.continueEditedButton.disabled = !canContinueEdited(request);
  const highlightEdit = Boolean(diff?.hasChanges) && !refs.continueEditedButton.disabled;
  const highlightOriginal = diff !== null && !diff.hasChanges;
  refs.continueEditedButton.classList.toggle("primary", highlightEdit);
  refs.continueEditedButton.classList.toggle("secondary", !highlightEdit);
  refs.continueUnchangedButton.classList.toggle("primary", highlightOriginal);
  refs.continueUnchangedButton.classList.toggle("secondary", !highlightOriginal);
  // Without a diff, such as after a header line with no colon, the text itself decides.
  const draft = ensureDraft(request);
  const edited = diff?.hasChanges ?? (bodyChanged || draft.headerText !== request.headerText);
  if (draft.edited !== edited) {
    draft.edited = edited;
    renderQueue();
  }
  if (!wasmApi) {
    refs.diffSummary.textContent = "WASM core is still loading.";
    return;
  }
  refs.diffSummary.classList.toggle("changed", Boolean(diff?.hasChanges));
  refs.diffSummary.textContent = diff?.summary ?? "Could not compute the request diff.";
}

function computeDraftDiff(request: RequestRecord): RequestDiff | null {
  const draft = ensureDraft(request);
  if (!wasmApi) {
    return null;
  }

  // Compare with the original in the draft's own form: on its one line, or spread over several.
  const originalText = draft.bodyText.includes("\n") ? formatJsonBody(request.body) : request.body.text;
  try {
    return wasmApi.computeDiff({
      originalHeaders: request.headers,
      editedHeaders: parseHeaderText(draft.headerText),
      // The body editor reports every line break as LF, so compare on those terms.
      originalBody: {
        ...request.body,
        text: normalizeNewlines(originalText),
      },
      editedBody: {
        ...request.body,
        text: normalizeNewlines(draft.bodyText),
      },
    });
  } catch {
    return null;
  }
}

function requestPhaseView(): { label: string; detail: string; tone: string } {
  if (state.debuggerStatus === "detached") {
    return {
      label: "detached",
      detail: detachedPhaseDetail(state.detachedReason),
      tone: state.detachedReason === "detached_from_panel" ? "muted" : "risk",
    };
  }

  if (state.debuggerStatus === "error") {
    return {
      label: "error",
      detail: state.lastError ?? "Debugger session failed.",
      tone: "risk",
    };
  }

  const selectedRequest = getSelectedRequest();
  if (selectedRequest) {
    const diff = computeDraftDiff(selectedRequest);
    if (!diff) {
      return { label: "held", detail: "Review the draft before sending.", tone: "warn" };
    }
    if (isExampleNote(state.tabUrl, selectedRequest)) {
      return diff.hasChanges
        ? { label: "edited, held", detail: "Choose Continue Edited, then look at the practice page.", tone: "warn" }
        : { label: "held", detail: "Change the title from Red light to Green light in Body payload below.", tone: "warn" };
    }
    if (diff.hasChanges) {
      return {
        label: "edited, held",
        detail: "The original is still held.",
        tone: "warn",
      };
    }
    if (canEditBody(selectedRequest) && selectedRequest.body.kind !== "empty") {
      return { label: "held", detail: "Edit the payload or send it unchanged.", tone: "warn" };
    }
    const path = requestPathLabel(selectedRequest.url).split("?", 1)[0];
    const label = path.length <= 48 ? `${selectedRequest.method} ${path}` : "This request";
    return {
      label: "held",
      detail: `${label} is held. Choose Continue Unchanged to send it as-is.`,
      tone: "warn",
    };
  }

  if (state.queue.length > 0) {
    return {
      label: "held",
      detail:
        "Select a request to inspect or edit it before sending.",
      tone: "warn",
    };
  }

  switch (state.requestPhase) {
    case "arming":
      return {
        label: "arming",
        detail: "Attaching Chrome debugger to the selected website tab.",
        tone: "warn",
      };
    case "waiting":
      return {
        label: "waiting",
        detail: "Trigger a Fetch or XHR in the armed tab. Reads (GET, HEAD) go through unless Also hold reads is on. A CORS preflight to an origin on the allowlist is always held. If your API uses another origin, add it to the allowlist.",
        tone: "ok",
      };
    case "forwarded":
      return {
        label: "forwarded",
        detail:
          "Chrome accepted the continue command. This does not prove remote receipt.",
        tone: "ok",
      };
    case "detached":
      return {
        label: "detached",
        detail: "Detached. Re-arm a website tab to intercept again.",
        tone: "risk",
      };
    case "error":
      return {
        label: "error",
        detail: state.lastError ?? "Debugger session failed.",
        tone: "risk",
      };
    case "held":
      return {
        label: "held",
        detail: "A matching request is intercepted and held in Stoplight's queue.",
        tone: "warn",
      };
    case "idle":
    default:
      return {
        label: "idle",
        detail: state.armTarget.status === "ready"
          ? "Matching requests will appear here."
          : state.armTarget.reason ?? "No supported website target is selected.",
        tone: state.armTarget.status === "ready" ? "ok" : "muted",
      };
  }
}

function detachedPhaseDetail(reason: string | null): string {
  switch (reason) {
    case "detached_from_panel":
      return "Interception stopped. Arm a tab to start again.";
    case "canceled_by_user":
      return "Chrome ended interception. Arm a tab to intercept again.";
    case "target_closed":
      return "The armed tab closed. Arm a tab to intercept again.";
    case "replaced_by_new_session":
      return "The previous session ended. Arm a tab to intercept again.";
    case "The extension worker restarted. Re-arm the tab to continue intercepting.":
      return "Stoplight restarted. Arm a tab to intercept again.";
    default:
      return "Interception ended. Arm a tab to intercept again.";
  }
}

function reconcileDrafts(): void {
  const activeIds = new Set(state.queue.map((request) => request.id));
  for (const requestId of Array.from(drafts.keys())) {
    if (!activeIds.has(requestId)) {
      drafts.delete(requestId);
    }
  }

  if (!selectedRequestId || !activeIds.has(selectedRequestId)) {
    selectedRequestId = state.queue[0]?.id ?? null;
  }
}

function getSelectedRequest(): RequestRecord | null {
  return state.queue.find((request) => request.id === selectedRequestId) ?? null;
}

function clearExampleReceipt(): void {
  expectedReceipt = null;
  refs.exampleReceipt.hidden = true;
  refs.exampleReceipt.textContent = "";
}

function ensureDraft(request: RequestRecord): DraftState {
  const existing = drafts.get(request.id);
  if (existing) {
    return existing;
  }

  const draft: DraftState = {
    headerText: request.headerText,
    bodyText: formatJsonBody(request.body),
    edited: false,
  };
  drafts.set(request.id, draft);
  return draft;
}

function send(command: PanelCommand, queuedAtMs?: number): void {
  const userAction = command.type !== "requestState";
  if (userAction && queuedAtMs === undefined && errorMessage !== null) {
    // The user has moved on from the last error.
    errorMessage = null;
    renderBanner();
  }
  if (!port) {
    queueCommand(command, queuedAtMs);
    scheduleReconnect();
    return;
  }

  try {
    port.postMessage(command);
  } catch (error) {
    port = null;
    queueCommand(command, queuedAtMs);
    scheduleReconnect(error instanceof Error ? error.message : null);
  }
}

// Keeps a click made while the worker restarts. Every reconnect asks for state anyway.
function queueCommand(command: PanelCommand, queuedAtMs = performance.now()): void {
  if (command.type !== "requestState") {
    queuedCommands.push({ command, atMs: queuedAtMs });
  }
}

function showBanner(message: string): void {
  errorMessage = message;
  renderBanner();
}

/** Says when allowlisted traffic in the armed tab went out without being held. */
function renderInterceptionNotice(): void {
  const armed = state.debuggerStatus === "attached" || state.debuggerStatus === "arming";
  refs.serviceWorkerHint.hidden = !(armed && interceptionNotice.serviceWorkerBypassed);
  const lines: string[] = [];
  const { unheldCount, lastUnheld, unavailable } = interceptionNotice;
  if (armed && unheldCount > 0 && lastUnheld) {
    const what = unheldCount === 1
      ? "1 request that Stoplight would hold was sent without being held"
      : `${unheldCount} requests that Stoplight would hold were sent without being held`;
    const why = lastUnheld.reason === "serviceWorker"
      ? "The page’s service worker answered it."
      : "Chrome did not offer it for holding.";
    lines.push(`${what}. Last: ${escapeHtml(lastUnheld.method)} ${escapeHtml(requestPathLabel(lastUnheld.url))}. ${why}`);
  }
  if (armed && unavailable.includes("serviceWorkerBypass")) {
    lines.push("Chrome would not let Stoplight bypass this page’s service worker, so requests it answers are not held.");
  }
  if (armed && unavailable.includes("childFrames")) {
    lines.push("Requests from cross-site frames on this page are not held.");
  }
  if (!lines.length) {
    refs.interceptionNotice.hidden = true;
    refs.interceptionNotice.replaceChildren();
    delete refs.interceptionNotice.dataset.html;
    return;
  }
  const html = `${lines.map((line) => `<span>${line}</span>`).join(" ")} <a href="${MISSING_REQUEST_HELP}" target="_blank" rel="noopener noreferrer">Why?</a>`;
  if (refs.interceptionNotice.dataset.html !== html) {
    refs.interceptionNotice.dataset.html = html;
    refs.interceptionNotice.innerHTML = html;
  }
  refs.interceptionNotice.hidden = false;
}

function renderBanner(): void {
  const message = connectionMessage ?? errorMessage;
  // Rewriting unchanged text would make a screen reader announce the alert again.
  if (refs.banner.textContent !== (message ?? "")) {
    refs.banner.textContent = message ?? "";
  }
  refs.banner.classList.toggle("hidden", message === null);
}

function clearReconnectTimer(): void {
  if (reconnectTimerId === null) {
    return;
  }

  window.clearTimeout(reconnectTimerId);
  reconnectTimerId = null;
}

function reconnectDelayMs(attempt: number): number {
  return Math.min(250 * 2 ** attempt, 2_000);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function query<T extends Element>(selector: string): T {
  const element = appRoot.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing element for selector: ${selector}`);
  }
  return element;
}
