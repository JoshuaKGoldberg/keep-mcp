import { Unavailable } from "../core/errors.ts";
import { duration } from "../core/util.ts";

export interface SendOptions {
	/** The tab to send to (omit for the browser itself). */
	sessionId?: string;
	timeoutMs?: number;
}

type Listener = (
	method: string,
	params: Record<string, unknown>,
	sessionId: string | undefined,
) => void;

interface Message {
	error?: { message?: string };
	id?: number;
	method?: string;
	params?: Record<string, unknown>;
	result?: Record<string, unknown>;
	sessionId?: string;
}

interface Pending {
	reject: (error: Error) => void;
	resolve: (result: Record<string, unknown>) => void;
	timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 10_000;

/**
 * A minimal Chrome DevTools Protocol client over Node's built-in WebSocket, attached to the whole browser. Each tab
 * is a flattened session. Only our own sessions send us events: nothing here subscribes to other tabs.
 */
export class Cdp {
	closed = false;
	readonly #listeners = new Set<Listener>();
	#nextId = 0;
	readonly #pending = new Map<number, Pending>();
	readonly #ws: WebSocket;

	private constructor(ws: WebSocket) {
		this.#ws = ws;
		ws.addEventListener("message", (event: MessageEvent) => {
			this.#receive(String(event.data));
		});
		ws.addEventListener("close", () => {
			this.#shutdown("The connection to the shared Chrome closed.");
		});
		ws.addEventListener("error", () => {
			this.#shutdown("The connection to the shared Chrome failed.");
		});
	}

	static async connect(url: string): Promise<Cdp> {
		const ws = new WebSocket(url);
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				ws.close();
				reject(
					new Unavailable(
						`Couldn't connect to the shared Chrome in ${duration(CONNECT_TIMEOUT_MS)}.`,
					),
				);
			}, CONNECT_TIMEOUT_MS);
			ws.addEventListener("open", () => {
				clearTimeout(timer);
				resolve();
			});
			ws.addEventListener("error", () => {
				clearTimeout(timer);
				reject(new Unavailable("Couldn't connect to the shared Chrome."));
			});
		});
		return new Cdp(ws);
	}

	/** Attach to a tab; returns the session id for talking to it. */
	async attach(
		targetId: string,
		options: { timeoutMs?: number } = {},
	): Promise<string> {
		return (
			await this.send<{ sessionId: string }>(
				"Target.attachToTarget",
				{ flatten: true, targetId },
				options,
			)
		).sessionId;
	}

	close(): void {
		this.#shutdown("Closed.");
		try {
			this.#ws.close();
		} catch {
			// already gone
		}
	}

	/** Open a background tab (it doesn't take focus); returns its target id. */
	async createTarget(url: string): Promise<string> {
		return (
			await this.send<{ targetId: string }>("Target.createTarget", {
				background: true,
				url,
			})
		).targetId;
	}

	/** Run JavaScript in a tab and return its value (awaiting a promise). */
	async evaluate(
		sessionId: string,
		expression: string,
		options: { timeoutMs?: number } = {},
	): Promise<unknown> {
		const result = await this.send<{
			exceptionDetails?: { text?: string };
			result?: { value?: unknown };
		}>(
			"Runtime.evaluate",
			{ awaitPromise: true, expression, returnByValue: true },
			{ sessionId, timeoutMs: options.timeoutMs },
		);
		if (result.exceptionDetails) {
			throw new Unavailable(
				`Script failed in the Keep tab: ${result.exceptionDetails.text ?? "error"}`,
			);
		}
		return result.result?.value;
	}

	/** Listen to events; returns a function that stops listening. */
	on(listener: Listener): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	send<T = Record<string, unknown>>(
		method: string,
		params: Record<string, unknown> = {},
		options: SendOptions = {},
	): Promise<T> {
		if (this.closed) {
			return Promise.reject(
				new Unavailable("The connection to the shared Chrome is closed."),
			);
		}
		const id = ++this.#nextId;
		const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#pending.delete(id);
				reject(
					new Unavailable(
						`Chrome didn't answer ${method} in ${duration(timeoutMs)}.`,
					),
				);
			}, timeoutMs);
			this.#pending.set(id, {
				reject,
				resolve: (result) => {
					resolve(result as T);
				},
				timer,
			});
			try {
				this.#ws.send(
					JSON.stringify({
						id,
						method,
						params,
						...(options.sessionId ? { sessionId: options.sessionId } : {}),
					}),
				);
			} catch {
				clearTimeout(timer);
				this.#pending.delete(id);
				reject(
					new Unavailable("The connection to the shared Chrome isn't open."),
				);
			}
		});
	}

	#receive(raw: string): void {
		let message: Message;
		try {
			message = JSON.parse(raw) as Message;
		} catch {
			return;
		}
		if (message.id === undefined) {
			for (const listener of message.method ? this.#listeners : []) {
				listener(message.method ?? "", message.params ?? {}, message.sessionId);
			}
			return;
		}
		const pending = this.#pending.get(message.id);
		if (!pending) {
			return;
		}
		this.#pending.delete(message.id);
		clearTimeout(pending.timer);
		if (message.error) {
			pending.reject(
				new Unavailable(`Chrome: ${message.error.message ?? "error"}`),
			);
		} else {
			pending.resolve(message.result ?? {});
		}
	}

	#shutdown(reason: string): void {
		if (this.closed) {
			return;
		}
		this.closed = true;
		for (const pending of this.#pending.values()) {
			clearTimeout(pending.timer);
			pending.reject(new Unavailable(reason));
		}
		this.#pending.clear();
	}
}
