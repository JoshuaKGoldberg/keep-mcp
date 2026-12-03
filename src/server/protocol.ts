/**
 * The daemon's socket protocol, one JSON object per line (python/keep_mcp.py speaks it too):
 *
 *   client → daemon   Request
 *   daemon → client   Accepted, then Reply      (the call ran, or failed)
 *                  or Restart                    (new code on disk: nothing ran; connect again)
 *
 * A client may send a request again only if it never got Accepted, or if Accepted said the tool doesn't write.
 */
import type { ErrorCode } from "../core/errors.ts";

/** Ask the daemon for its tool list, or to open Keep's tab and sync ahead of a call. */
export const LIST_TOOLS = "__tools__";
export const WARM_UP = "__warm__";

export interface Accepted {
	accepted: true;
	/** Whether the tool changes things: if the daemon goes away after this, the call must not be sent again. */
	write: boolean;
}

export type Frame = Accepted | Reply | Restart;

/** How the call went, with the daemon's code version (so fronts notice new tools). */
export type Reply =
	| { code: ErrorCode; error: string; ok: false; version: number }
	| { ok: true; result: unknown; version: number };

export interface Request {
	args?: Record<string, unknown>;
	caller?: string;
	name: string;
}

export interface Restart {
	restart: true;
}

/** A stopping daemon waits this long for calls in progress before giving up on them. */
export const STOP_GRACE_MS = 60_000;
/**
 * How long a client keeps trying to reach a daemon (starting one if need be) before giving up: long enough for an
 * old daemon to finish its calls and a new one to start.
 */
export const CONNECT_PATIENCE_MS = STOP_GRACE_MS + 15_000;
/** How long a client waits for a call's reply. */
export const CALL_TIMEOUT_MS = 120_000;
/** Waits between tries: for a daemon that's starting, and after one that couldn't take the call. */
export const ABSENT_RETRY_MS = 50;
export const RETRY_MS = 100;
/** How often a client may start a daemon while waiting for one. */
export const SPAWN_EVERY_MS = 3000;
