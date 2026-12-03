import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";

import { errorFromCode, Internal, KeepError } from "../core/errors.ts";
import { LOG, RUN, SOCK } from "../core/paths.ts";
import { duration, sleep } from "../core/util.ts";
import {
	ABSENT_RETRY_MS,
	CALL_TIMEOUT_MS,
	CONNECT_PATIENCE_MS,
	type Frame,
	LIST_TOOLS,
	type Reply,
	type Request,
	RETRY_MS,
	SPAWN_EVERY_MS,
} from "./protocol.ts";

/** The longest unix socket path macOS takes (Linux takes 107). */
const SOCKET_PATH_MAX = 103;

export interface RequestOptions {
	sock?: string;
	/** Starts a daemon when none answers (tests pass their own). */
	spawn?: () => void;
	timeoutMs?: number;
}

/** A tool as the daemon lists it: what MCP clients see. */
export interface ToolInfo {
	annotations: Record<string, boolean>;
	description: string;
	inputSchema: Record<string, unknown>;
	name: string;
}

/** How one try went: no daemon, nothing ran (safe to send again), a reply, or the daemon went away mid-call. */
type Attempt =
	| { kind: "absent" }
	| { kind: "notRun" }
	| { kind: "reply"; reply: Reply }
	| { kind: "stopped"; write: boolean };

/** Run a tool in the daemon. Returns the result or throws KeepError. */
export async function callTool(
	name: string,
	args: Record<string, unknown>,
	caller: string,
	options: RequestOptions = {},
): Promise<unknown> {
	return unwrap(await request({ args, caller, name }, options)).result;
}

/** The daemon's tools (not this file's, which may be newer), with its code version. */
export async function listTools(
	options: RequestOptions = {},
): Promise<{ tools: ToolInfo[]; version: number }> {
	const reply = unwrap(await request({ name: LIST_TOOLS }, options));
	if (!Array.isArray(reply.result)) {
		throw new Internal("The Keep daemon didn't list its tools.");
	}
	return { tools: reply.result as ToolInfo[], version: reply.version };
}

/**
 * Send a request to the daemon, starting one if none is running, and return its reply. Sends again only when
 * nothing can have run: no daemon, a restart, or a daemon gone before accepting (or mid-way through a read).
 */
export async function request(
	req: Request,
	options: RequestOptions = {},
): Promise<Reply> {
	const {
		sock = SOCK,
		spawn: start = spawnDaemon,
		timeoutMs = CALL_TIMEOUT_MS,
	} = options;
	if (Buffer.byteLength(sock) > SOCKET_PATH_MAX) {
		throw new KeepError(
			`The daemon's socket path is too long for this system (${String(Buffer.byteLength(sock))} bytes, at most ${String(SOCKET_PATH_MAX)}): point KEEP_MCP_DIR at a shorter folder. ${sock}`,
		);
	}
	const started = Date.now();
	let lastSpawnAt = 0;
	while (Date.now() - started < CONNECT_PATIENCE_MS) {
		const result = await attempt(sock, req, timeoutMs);
		switch (result.kind) {
			case "absent":
				if (Date.now() - lastSpawnAt > SPAWN_EVERY_MS) {
					start();
					lastSpawnAt = Date.now();
				}
				await sleep(ABSENT_RETRY_MS);
				break;
			case "notRun":
				await sleep(RETRY_MS);
				break;
			case "reply":
				return result.reply;
			case "stopped":
				if (result.write) {
					throw new KeepError(
						"The Keep daemon stopped mid-call. Don't retry: read the note first (keep_history shows saved changes).",
					);
				}
				await sleep(RETRY_MS); // a read: safe to send again, once the daemon is back
				break;
		}
	}
	throw new KeepError(`The Keep daemon isn't answering; see ${LOG}.`);
}

/** One try: connect, send the request, read the daemon's answer. */
function attempt(
	sock: string,
	request: Request,
	timeoutMs: number,
): Promise<Attempt> {
	return new Promise((resolve, reject) => {
		const conn = net.createConnection(sock);
		let buffer = "";
		let accepted: undefined | { write: boolean };
		let settled = false;
		const finish = (result: Attempt) => {
			if (!settled) {
				settled = true;
				conn.destroy();
				resolve(result);
			}
		};
		const dropped = () => {
			finish(
				accepted
					? { kind: "stopped", write: accepted.write }
					: { kind: "notRun" },
			);
		};
		conn.setEncoding("utf8");
		conn.setTimeout(timeoutMs, () => {
			if (!settled) {
				settled = true;
				conn.destroy();
				reject(
					new KeepError(
						`Keep didn't answer in ${duration(timeoutMs)}.${accepted?.write ? " Don't retry the change: read the note first." : ""}`,
					),
				);
			}
		});
		conn.on("connect", () => conn.write(JSON.stringify(request) + "\n"));
		conn.on("error", (error: NodeJS.ErrnoException) => {
			if (
				!accepted &&
				(error.code === "ENOENT" || error.code === "ECONNREFUSED")
			) {
				finish({ kind: "absent" });
			} else {
				dropped();
			}
		});
		conn.on("close", dropped);
		conn.on("data", (chunk: string) => {
			buffer += chunk;
			for (
				let end = buffer.indexOf("\n");
				end >= 0;
				end = buffer.indexOf("\n")
			) {
				let frame: Frame;
				try {
					frame = JSON.parse(buffer.slice(0, end)) as Frame;
				} catch {
					dropped();
					return;
				}
				buffer = buffer.slice(end + 1);
				if ("restart" in frame) {
					finish({ kind: "notRun" }); // new code: nothing ran
					return;
				}
				if ("accepted" in frame) {
					accepted = { write: frame.write };
					continue;
				}
				finish({ kind: "reply", reply: frame });
				return;
			}
		});
	});
}

function spawnDaemon(): void {
	fs.mkdirSync(RUN, { mode: 0o700, recursive: true });
	const logFile = fs.openSync(LOG, "a", 0o600);
	spawn(process.execPath, [process.argv[1] ?? "", "--daemon"], {
		detached: true,
		env: process.env,
		stdio: ["ignore", "ignore", logFile],
	}).unref();
	fs.closeSync(logFile);
}

/** A reply that went through, or its error thrown as the same kind of KeepError. */
function unwrap(reply: Reply): Extract<Reply, { ok: true }> {
	if (!reply.ok) {
		throw errorFromCode(reply.code, reply.error);
	}
	return reply;
}
