import { KeepError, SignedOut, Unavailable } from "../core/errors.ts";
import { API, CDP_HTTP, KEEP_ORIGIN, PROXY, STATE } from "../core/paths.ts";
import {
	duration,
	loadJson,
	log,
	MINUTE_MS,
	pidAlive,
	privateWrite,
	sleep,
} from "../core/util.ts";
import { Cdp } from "./cdp.ts";
import { startChrome } from "./chrome.ts";

/** Where Keep's sync requests go. The browser is one; tests use a fake. */
export interface KeepApi {
	post(path: string, body: unknown): Promise<unknown>;
}

/** The daemon's handle on Keep's tab: whether it's open, opening it ahead of a call, and closing it when idle. */
export interface KeepTab {
	close(): Promise<void>;
	ensure(): Promise<unknown>;
	readonly lastUse: number;
	readonly open: boolean;
}

const SIGNED_OUT = `Not signed in to Google Keep in the Chrome keep-mcp uses (DevTools at ${CDP_HTTP}): ask the user to sign in to keep.google.com in that window.`;

/** window.name of our tabs: our pid, so a later daemon can tell an orphaned tab from a live one. */
const TAB_MARK = `keep-mcp:${String(process.pid)}`;
/** Tab names this daemon and the older Python one used ("keep-mcp:<pid>", the Python one adding ":hold:<until>"). */
const TAB_MARK_PATTERN = /^keep-mcp:(\d+)(?::hold:(\d+))?$/;
const KEEP_TAB_URL =
	/^(https:\/\/(keep\.google\.com|notes-pa\.clients6\.google\.com)|about:blank|chrome-error:)/;
const API_ORIGIN = new URL(PROXY).origin;

const CHROME_START_MS = MINUTE_MS;
const CHROME_POLLS = 30;
const CHROME_POLL_MS = 1000;
const QUICK_MS = 5000;
const PROBE_MS = 2000;
/** Attaching to a tab to read its name: a little longer than the read itself. */
const ATTACH_PROBE_MS = 3000;
const TAB_LOAD_MS = 5000;
const TAB_POLL_MS = 50;
const KEY_PAGE_LOAD_MS = 15_000;
const FETCH_ABORT_MS = 25_000;
/** A little longer than the in-page abort, so the page's own error comes back rather than a timeout. */
const EVALUATE_TIMEOUT_MS = FETCH_ABORT_MS + 5000;
const ATTEMPTS = 3;
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const NETWORK_RETRY_MS = 500;
const SERVER_RETRY_MS = 800;
const ERROR_SNIPPET = 300;

/**
 * Runs in the tab: signs a request the way Keep web's own client does (SAPISIDHASH from the browser's cookies) and
 * sends it from Keep's API origin, so the cookies go along. The cookies never reach Node.
 */
const SIGNED_FETCH = String.raw`async ({ url, body, origin, abortMs, snippet }) => {
  const cookie = (name) => (document.cookie.match(new RegExp('(?:^|; )' + name.replace(/[-]/g, '\\-') + '=([^;]+)')) || [])[1];
  if (!cookie('SAPISID')) return { signedOut: true };
  const seconds = Math.floor(Date.now() / 1000);
  const sha1 = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text)))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  const hashes = [];
  for (const [name, scheme] of [['SAPISID', 'SAPISIDHASH'], ['__Secure-1PAPISID', 'SAPISID1PHASH'], ['__Secure-3PAPISID', 'SAPISID3PHASH']]) {
    const value = cookie(name);
    if (value) hashes.push(scheme + ' ' + seconds + '_' + await sha1(seconds + ' ' + value + ' ' + origin));
  }
  const abort = new AbortController(), timer = setTimeout(() => abort.abort(), abortMs);
  try {
    const response = await fetch(url, { method: 'POST', credentials: 'include', body: JSON.stringify(body), signal: abort.signal, headers: {
      authorization: hashes.join(' '), 'content-type': 'application/json', 'x-goog-authuser': '0', 'x-origin': origin, 'x-referer': origin } });
    const text = await response.text();
    let json = null; try { json = JSON.parse(text); } catch (e) {}
    return { status: response.status, json, text: json ? null : text.slice(0, snippet) };
  } catch (e) {
    return { netError: String(e).slice(0, snippet) };
  } finally { clearTimeout(timer); }
}`;

interface FetchResult {
	json?: Record<string, unknown> & { error?: { message?: string } };
	netError?: string;
	signedOut?: boolean;
	status?: number;
	text?: string;
}

/**
 * The authenticated way to reach Keep: one small background tab on Keep's API origin in the shared Chrome, driven
 * over DevTools. Opened on demand and closed when idle (by the daemon).
 */
export class Browser implements KeepApi, KeepTab {
	lastUse = 0;
	get open(): boolean {
		return (
			this.#session !== undefined &&
			this.#cdp !== undefined &&
			!this.#cdp.closed
		);
	}
	#cdp: Cdp | undefined;
	#key: string | undefined;
	#session: string | undefined;
	#target: string | undefined;

	constructor() {
		this.#key = loadJson<{ key?: string }>(STATE, {}).key;
	}

	/** Close our tab and the DevTools connection (over HTTP if the connection already dropped). */
	async close(): Promise<void> {
		const cdp = this.#cdp;
		const target = this.#target;
		this.#cdp = this.#session = this.#target = undefined;
		if (target && cdp && !cdp.closed) {
			await cdp
				.send(
					"Target.closeTarget",
					{ targetId: target },
					{ timeoutMs: QUICK_MS },
				)
				.catch(() => undefined);
		} else if (target) {
			await fetch(`${CDP_HTTP}/json/close/${target}`, {
				signal: AbortSignal.timeout(QUICK_MS),
			}).catch(() => undefined);
		}
		cdp?.close();
	}

	/** Our tab, open and on Keep's API origin: reused when healthy, reloaded when it drifted, else opened afresh. */
	async ensure(): Promise<{ cdp: Cdp; session: string }> {
		this.lastUse = Date.now();
		const cdp = this.#cdp;
		const session = this.#session;
		if (this.open && cdp && session) {
			try {
				if (
					(await cdp.evaluate(session, "location.origin", {
						timeoutMs: QUICK_MS,
					})) === API_ORIGIN
				) {
					return { cdp, session };
				}
				// an error page (the computer was offline when it opened, say): load it again
				await cdp.send("Page.navigate", { url: PROXY }, { sessionId: session });
				if (await this.#waitForProxy(cdp, session)) {
					return { cdp, session };
				}
			} catch {
				// fall through to a fresh tab
			}
		}
		await this.close(); // whatever is left of an earlier tab or connection
		const fresh = await Cdp.connect(await browserDevtoolsUrl());
		this.#cdp = fresh;
		this.#target = await fresh.createTarget(PROXY);
		this.#session = await fresh.attach(this.#target);
		if (!(await this.#waitForProxy(fresh, this.#session))) {
			await this.close();
			throw new Unavailable(
				`Keep's tab didn't load in ${duration(TAB_LOAD_MS)}. Is this computer online?`,
			);
		}
		await this.#markTab(fresh, this.#session);
		void this.#closeOrphans(fresh);
		return { cdp: fresh, session: this.#session };
	}

	async post(path: string, body: unknown): Promise<unknown> {
		const { cdp, session } = await this.ensure();
		this.#key ??= await this.#fetchKey(cdp);
		for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
			const args = {
				abortMs: FETCH_ABORT_MS,
				body,
				origin: KEEP_ORIGIN,
				snippet: ERROR_SNIPPET,
				url: `${API}${path}?alt=json&key=${encodeURIComponent(this.#key)}`,
			};
			const result = (await cdp.evaluate(
				session,
				`(${SIGNED_FETCH})(${JSON.stringify(args)})`,
				{ timeoutMs: EVALUATE_TIMEOUT_MS },
			)) as FetchResult;
			if ((await this.#outcome(result, attempt, cdp)) === "answered") {
				return result.json ?? {};
			}
		}
		throw new Unavailable("Google Keep didn't answer properly; try again.");
	}

	/** Close tabs a dead keep-mcp process (this one's or the old Python one's) left behind. */
	async #closeOrphans(cdp: Cdp): Promise<void> {
		try {
			const { targetInfos } = await cdp.send<{
				targetInfos: { targetId: string; type: string; url: string }[];
			}>("Target.getTargets");
			for (const tab of targetInfos) {
				if (
					tab.type === "page" &&
					tab.targetId !== this.#target &&
					KEEP_TAB_URL.test(tab.url) &&
					(await this.#isOrphan(cdp, tab.targetId))
				) {
					await cdp.send("Target.closeTarget", { targetId: tab.targetId });
					log(`closed an orphaned Keep tab (${tab.targetId})`);
				}
			}
		} catch {
			// best effort
		}
	}

	/**
	 * Keep web's API key, read from the URL of its own first sync request (the key is in Keep's page script). Settles
	 * on that request, on a redirect to Google's sign-in, or after KEY_PAGE_LOAD_MS.
	 */
	async #fetchKey(cdp: Cdp): Promise<string> {
		const targetId = await cdp.createTarget("about:blank");
		let stopListening: () => void = () => undefined;
		try {
			const session = await cdp.attach(targetId);
			const firstRequest = new Promise<string>((resolve, reject) => {
				const timer = setTimeout(() => {
					reject(
						new Unavailable(
							`Keep's page didn't load in ${duration(KEY_PAGE_LOAD_MS)}; try again in a moment.`,
						),
					);
				}, KEY_PAGE_LOAD_MS);
				stopListening = cdp.on((method, params, sid) => {
					if (sid !== session || method !== "Network.requestWillBeSent") {
						return;
					}
					const { url } = params.request as { url: string };
					if (url.includes("/notes/v1/") && url.includes("key=")) {
						clearTimeout(timer);
						resolve(url);
					} else if (
						// the page itself, not a frame in it such as Google's cookie refresher (/RotateCookiesPage)
						params.frameId === targetId &&
						params.type === "Document" &&
						URL.canParse(url) &&
						new URL(url).hostname === "accounts.google.com"
					) {
						clearTimeout(timer);
						reject(
							new SignedOut(
								`${SIGNED_OUT} (Keep's page went to Google's sign-in.)`,
							),
						);
					}
				});
			});
			firstRequest.catch(() => undefined); // awaited below; don't let an early failure go unhandled
			await cdp.send("Network.enable", {}, { sessionId: session });
			await this.#markTab(cdp, session);
			await cdp.send(
				"Page.navigate",
				{ url: `${KEEP_ORIGIN}/` },
				{ sessionId: session },
			);
			const key = new URL(await firstRequest).searchParams.get("key");
			if (!key) {
				throw new KeepError("Couldn't find Keep's API key.");
			}
			privateWrite(STATE, JSON.stringify({ key }));
			return key;
		} finally {
			stopListening();
			await cdp.send("Target.closeTarget", { targetId }).catch(() => undefined);
		}
	}

	/** Whether a tab was left by a keep-mcp process that has died (and whose hold, if any, has run out). */
	async #isOrphan(cdp: Cdp, targetId: string): Promise<boolean> {
		let session: string | undefined;
		try {
			session = await cdp.attach(targetId, { timeoutMs: ATTACH_PROBE_MS });
			const name = await cdp.evaluate(session, "window.name", {
				timeoutMs: PROBE_MS,
			});
			const mark =
				typeof name === "string" ? TAB_MARK_PATTERN.exec(name) : null;
			return (
				Boolean(mark) &&
				!pidAlive(Number(mark?.[1])) &&
				Number(mark?.[2] ?? 0) * 1000 < Date.now()
			);
		} catch {
			return false; // not ours to judge
		} finally {
			if (session) {
				await cdp
					.send("Target.detachFromTarget", { sessionId: session })
					.catch(() => undefined);
			}
		}
	}

	async #markTab(cdp: Cdp, session: string): Promise<void> {
		await cdp.evaluate(session, `window.name = ${JSON.stringify(TAB_MARK)}`);
	}

	/** What a fetch's result means: "answered" (the json holds Keep's answer), "retry", or it throws. */
	async #outcome(
		result: FetchResult,
		attempt: number,
		cdp: Cdp,
	): Promise<"answered" | "retry"> {
		const last = attempt === ATTEMPTS;
		if (result.signedOut) {
			throw new SignedOut(
				`${SIGNED_OUT} (Keep's tab has no Google sign-in cookie.)`,
			);
		}
		if (result.netError) {
			if (last) {
				throw new Unavailable(
					`Couldn't reach Google Keep (${result.netError}). This computer may be offline.`,
				);
			}
			await sleep(NETWORK_RETRY_MS * attempt);
			return "retry";
		}
		const status = result.status ?? 0;
		if (status === 200) {
			return "answered";
		}
		const message = (result.json?.error?.message ?? result.text ?? "").slice(
			0,
			ERROR_SNIPPET,
		);
		if (status === 401) {
			throw new SignedOut(`${SIGNED_OUT} (Keep answered 401: ${message})`);
		}
		if (
			attempt === 1 &&
			(status === 400 || status === 403) &&
			message.toLowerCase().includes("key")
		) {
			this.#key = await this.#fetchKey(cdp); // Google rotated Keep's API key
			return "retry";
		}
		if (RETRY_STATUSES.has(status) && !last) {
			await sleep(SERVER_RETRY_MS * attempt);
			return "retry";
		}
		throw new Unavailable(`Google Keep answered ${String(status)}: ${message}`);
	}

	/** Wait for the tab to finish loading Keep's API origin. */
	async #waitForProxy(cdp: Cdp, session: string): Promise<boolean> {
		const until = Date.now() + TAB_LOAD_MS;
		while (Date.now() < until) {
			try {
				const state = await cdp.evaluate(
					session,
					"location.origin + ' ' + document.readyState",
					{ timeoutMs: PROBE_MS },
				);
				if (
					state === `${API_ORIGIN} interactive` ||
					state === `${API_ORIGIN} complete`
				) {
					return true;
				}
			} catch {
				// still navigating
			}
			await sleep(TAB_POLL_MS);
		}
		return false;
	}
}

/** The Chrome's browser-wide DevTools address, starting Chrome if it isn't running. */
async function browserDevtoolsUrl(): Promise<string> {
	const read = async () =>
		(await devtoolsJson<{ webSocketDebuggerUrl: string }>("/json/version"))
			.webSocketDebuggerUrl;
	try {
		return await read();
	} catch {
		if (!(await startChrome(CHROME_START_MS))) {
			throw new Unavailable(
				`No Chrome answers at ${CDP_HTTP}, and keep-mcp found none to start: install Chrome, or set chromeStart in config.json.`,
			);
		}
		for (let poll = 0; poll < CHROME_POLLS; poll++) {
			try {
				return await read();
			} catch {
				await sleep(CHROME_POLL_MS);
			}
		}
		throw new Unavailable(`Chrome didn't start answering at ${CDP_HTTP}.`);
	}
}

async function devtoolsJson<T>(path: string): Promise<T> {
	const response = await fetch(CDP_HTTP + path, {
		signal: AbortSignal.timeout(QUICK_MS),
	});
	return (await response.json()) as T;
}
