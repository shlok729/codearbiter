import type { Client } from './api.ts';

export interface ServerEvent {
  event: string;
  // Tests read many shapes; the server validates them against the contracts.
  data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** A minimal EventSource that shows everything it received. */
export class EventStream {
  readonly response: Response;
  readonly events: ServerEvent[] = [];
  /** The raw stream, for leak checks and keepalive comments. */
  text = '';
  ended = false;
  readonly #abort: AbortController;

  private constructor(response: Response, abort: AbortController) {
    this.response = response;
    this.#abort = abort;
    void this.#read();
  }

  static async open(client: Client, submissionId: string): Promise<EventStream> {
    const abort = new AbortController();
    const response = await fetch(`${client.base}/api/v1/submissions/${submissionId}/events`, {
      headers: client.cookie ? { Cookie: client.cookie } : {},
      signal: abort.signal,
    });
    return new EventStream(response, abort);
  }

  async #read(): Promise<void> {
    const decoder = new TextDecoder();
    let parsed = 0;
    try {
      for await (const chunk of this.response.body ?? []) {
        this.text += decoder.decode(chunk as Uint8Array, { stream: true });
        for (let end; (end = this.text.indexOf('\n\n', parsed)) !== -1; parsed = end + 2) {
          const block = this.text.slice(parsed, end);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (event && data) this.events.push({ event, data: JSON.parse(data) });
        }
      }
    } catch {
      // Closed by the test or by the server.
    }
    this.ended = true;
  }

  /** Leaves without telling the server first, as a closed browser tab does. */
  close(): void {
    this.#abort.abort();
  }
}
