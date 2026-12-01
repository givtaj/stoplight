// A single user-requested read of the response to the Notes walkthrough POST.
// This object is transient and never enters the queue or either storage area.
export class ExampleReceipt {
  private responseMatches = false;
  private loaded = false;
  private continued = false;
  private reading = false;
  private closed = false;
  private readonly timeout = setTimeout(() => this.finish(null), 15_000);

  constructor(
    readonly session: { tabId: number; sessionId?: string },
    private readonly networkId: string,
    private readonly url: string,
    private readonly stillOnExample: () => Promise<boolean>,
    private readonly readBody: () => Promise<unknown>,
    private readonly report: (title: string | null) => void,
  ) {}

  dispose(): void {
    this.closed = true;
    clearTimeout(this.timeout);
  }

  finish(title: string | null): void {
    if (this.closed) return;
    this.dispose();
    this.report(title);
  }

  didContinue(): void {
    this.continued = true;
    void this.readIfReady();
  }

  async onNetworkEvent(method: string, params: unknown): Promise<void> {
    const event = params as {
      requestId?: string;
      redirectResponse?: unknown;
      encodedDataLength?: number;
      response?: {
        url: string;
        status: number;
        mimeType: string;
        fromDiskCache?: boolean;
        fromServiceWorker?: boolean;
        fromPrefetchCache?: boolean;
      };
    } | null;
    if (event?.requestId !== this.networkId || this.closed) return;
    switch (method) {
      case "Network.requestWillBeSent":
        if (event.redirectResponse) this.finish(null);
        return;
      case "Network.requestServedFromCache":
      case "Network.loadingFailed":
        this.finish(null);
        return;
      case "Network.responseReceived": {
        const response = event.response;
        if (response?.url !== this.url || response.status !== 201 || response.mimeType?.toLowerCase() !== "application/json"
          || response.fromDiskCache || response.fromServiceWorker || response.fromPrefetchCache) {
          this.finish(null);
          return;
        }
        this.responseMatches = true;
        break;
      }
      case "Network.loadingFinished":
        if (event.encodedDataLength !== undefined && event.encodedDataLength > 64 * 1024) {
          this.finish(null);
          return;
        }
        this.loaded = true;
        break;
      default:
        return;
    }
    await this.readIfReady();
  }

  private async readIfReady(): Promise<void> {
    if (this.closed || this.reading || !this.continued || !this.responseMatches || !this.loaded) return;
    this.reading = true;
    try {
      // A navigation or a panel/session close may race the asynchronous tab lookup.
      if (!await this.stillOnExample() || this.closed) {
        this.finish(null);
        return;
      }
      const reply = await this.readBody() as { body?: string; base64Encoded?: boolean } | undefined;
      if (this.closed) return;
      if (typeof reply?.body !== "string" || reply.body.length > 64 * 1024) {
        this.finish(null);
        return;
      }
      const json = reply.base64Encoded
        ? new TextDecoder().decode(Uint8Array.from(atob(reply.body), (byte) => byte.charCodeAt(0)))
        : reply.body;
      const title: unknown = JSON.parse(json)?.data?.title;
      this.finish(typeof title === "string" && title.trim().length > 0 && title.length <= 100 ? title : null);
    } catch {
      this.finish(null);
    }
  }
}
