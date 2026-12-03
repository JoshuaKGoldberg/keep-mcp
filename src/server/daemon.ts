import * as fs from "node:fs";
import * as net from "node:net";

import { errorDetail, errorText, KeepError } from "../core/errors.ts";
import { SOCK } from "../core/paths.ts";
import { HOUR_MS, log, MINUTE_MS } from "../core/util.ts";
import { getBrowser, getModel } from "../state.ts";
import { BY_NAME, toolList } from "../tools/index.ts";
import { claimSocket } from "./claim.ts";
import {
	type Frame,
	LIST_TOOLS,
	type Reply,
	type Request,
	STOP_GRACE_MS,
	WARM_UP,
} from "./protocol.ts";
import { Queue } from "./queue.ts";
import { runTool } from "./run.ts";

/** After a call, keep syncing in the background for this long, so the conversation's next call needs no sync first. */
const HOT_MS = 2 * MINUTE_MS;
/** How often the daemon looks at its socket, syncs a recently used copy, and checks for idleness. */
const TICK_MS = 2500;
/** Close the tab after 15 idle minutes (a later call reopens it in well under a second). */
const TAB_IDLE_MS = 15 * MINUTE_MS;
/** The daemon (and its copy of the notes) goes away after 6 idle hours. */
const DAEMON_IDLE_MS = 6 * HOUR_MS;
/** A client must send its request this soon after connecting. */
const REQUEST_TIMEOUT_MS = 30_000;
/** A request line longer than this is refused (it's one tool call's arguments). */
const MAX_REQUEST_BYTES = 4_000_000;

/** The shared daemon: one Keep tab and copy of the notes for every session and any remote connector. */
export async function daemon(): Promise<void> {
	const version = codeVersion();
	const queue = new Queue();
	const server = net.createServer();
	const socketIno = await claimSocket(server);
	if (socketIno === undefined) {
		return; // another daemon is running
	}
	const stillOurs = () =>
		fs.statSync(SOCK, { throwIfNoEntry: false })?.ino === socketIno;
	getModel(); // load the cache
	log(`daemon started (node ${process.version})`);
	let lastCall = Date.now();
	let stopping = false;
	let syncing = false;

	/**
	 * Finish the calls already accepted, save, close the tab, and exit. Until then the socket stays ours and answers
	 * "restart", so a new daemon can't start writing alongside this one.
	 */
	const stop = async (why: string) => {
		if (stopping) {
			return;
		}
		stopping = true;
		log(`daemon stopping: ${why}`);
		setTimeout(() => process.exit(0), STOP_GRACE_MS).unref();
		await queue.drain();
		getModel().save();
		await getBrowser().close();
		if (stillOurs()) {
			fs.rmSync(SOCK, { force: true });
		}
		server.close();
		process.exit(0);
	};

	const handle = async (conn: net.Socket, request: Request) => {
		if (stopping || codeVersion() !== version) {
			finish(conn, { restart: true }); // nothing runs here; the caller tries again
			void stop("code changed");
			return;
		}
		write(conn, {
			accepted: true,
			write: Boolean(BY_NAME.get(request.name)?.write),
		});
		lastCall = Date.now();
		let reply: Reply;
		try {
			const result = await queue.run(async () => {
				if (conn.destroyed) {
					throw new KeepError(
						"The caller went away before this ran, so it didn't run.",
					);
				}
				switch (request.name) {
					case LIST_TOOLS:
						return toolList();
					case WARM_UP:
						await getBrowser().ensure();
						await getModel().sync();
						return "warm";
					default:
						return runTool(request.name, request.args ?? {}, request.caller);
				}
			});
			reply = { ok: true, result, version };
		} catch (error) {
			reply =
				error instanceof KeepError
					? { code: error.code, error: error.message, ok: false, version }
					: {
							code: "internal",
							error: `Error: ${errorText(error)}`,
							ok: false,
							version,
						};
		}
		finish(conn, reply);
	};

	/** Every few seconds: notice a lost socket, keep a recently used copy fresh, close an idle tab, exit when idle. */
	const tick = () => {
		if (stopping) {
			return;
		}
		if (!stillOurs()) {
			void stop("another daemon took the socket");
			return;
		}
		const idle = Date.now() - lastCall;
		if (getBrowser().open && idle < HOT_MS && !syncing && !queue.pending) {
			syncing = true;
			void queue
				.run(() => getModel().sync({ force: true }))
				.catch((error: unknown) => {
					log(`background sync: ${errorText(error)}`);
				})
				.finally(() => {
					syncing = false;
				});
		}
		if (
			getBrowser().open &&
			Date.now() - getBrowser().lastUse > TAB_IDLE_MS &&
			!queue.pending
		) {
			void queue.run(() => getBrowser().close());
		}
		if (idle > DAEMON_IDLE_MS) {
			void stop("idle");
		}
	};

	server.on("connection", (conn) => {
		readRequest(conn, (request) => void handle(conn, request));
	});
	setInterval(tick, TICK_MS).unref();
	for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const) {
		process.on(signal, () => void stop(signal));
	}
	process.on("unhandledRejection", (error) => {
		log(`unhandled rejection: ${errorDetail(error)}`);
	});
	process.on("uncaughtException", (error) => {
		log(`uncaught exception: ${errorDetail(error)}`);
		void stop("uncaught exception");
	});
	await new Promise<void>((resolve) => server.on("close", resolve));
}

/** The code version: when the file this daemon runs from last changed. */
function codeVersion(): number {
	try {
		return fs.statSync(process.argv[1] ?? "").mtimeMs;
	} catch {
		return 0;
	}
}

/** Send the last frame and close the connection. */
function finish(conn: net.Socket, frame: Frame): void {
	conn.end(JSON.stringify(frame) + "\n");
}

/** Read one request line from a connection, then hand it over. */
function readRequest(
	conn: net.Socket,
	onRequest: (request: Request) => void,
): void {
	let buffer = "";
	conn.setEncoding("utf8");
	conn.setTimeout(REQUEST_TIMEOUT_MS, () => conn.destroy());
	conn.on("error", () => undefined);
	conn.on("data", (chunk: string) => {
		buffer += chunk;
		const end = buffer.indexOf("\n");
		if (end < 0) {
			if (buffer.length > MAX_REQUEST_BYTES) {
				conn.destroy();
			}
			return;
		}
		conn.removeAllListeners("data");
		conn.setTimeout(0); // the call itself may take a while
		try {
			onRequest(JSON.parse(buffer.slice(0, end)) as Request);
		} catch {
			conn.destroy();
		}
	});
}

/** Send a frame, keeping the connection open for the next one. */
function write(conn: net.Socket, frame: Frame): void {
	conn.write(JSON.stringify(frame) + "\n");
}
