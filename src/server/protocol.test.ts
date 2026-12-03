import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { NotFound } from "../core/errors.ts";
import { callTool, request } from "./client.ts";
import {
	ABSENT_RETRY_MS,
	CALL_TIMEOUT_MS,
	CONNECT_PATIENCE_MS,
	type Frame,
	LIST_TOOLS,
	RETRY_MS,
	SPAWN_EVERY_MS,
	STOP_GRACE_MS,
	WARM_UP,
} from "./protocol.ts";

describe("python/keep_mcp.py", () => {
	const python = fs.readFileSync(
		new URL("../../python/keep_mcp.py", import.meta.url),
		"utf8",
	);
	const constant = (name: string) =>
		new RegExp(`^${name} = (.+)$`, "m").exec(python)?.[1];

	it("mirrors the protocol's constants", () => {
		expect(constant("STOP_GRACE_S")).toBe(String(STOP_GRACE_MS / 1000));
		expect(constant("CONNECT_PATIENCE_S")).toBe(
			`STOP_GRACE_S + ${String((CONNECT_PATIENCE_MS - STOP_GRACE_MS) / 1000)}`,
		);
		expect(constant("SPAWN_EVERY_S")).toBe(String(SPAWN_EVERY_MS / 1000));
		expect(constant("CALL_TIMEOUT_S")).toBe(String(CALL_TIMEOUT_MS / 1000));
		expect(constant("ABSENT_RETRY_S")).toBe(String(ABSENT_RETRY_MS / 1000));
		expect(constant("RETRY_S")).toBe(String(RETRY_MS / 1000));
		expect(constant("LIST_TOOLS")).toBe(JSON.stringify(LIST_TOOLS));
		expect(constant("WARM_UP")).toBe(JSON.stringify(WARM_UP));
	});
});

/** A stand-in daemon: each connection gets the next scripted list of frames (undefined: hang up without a word). */
function fakeDaemon(script: (Frame[] | undefined)[]): {
	connections: () => number;
	sock: string;
	stop: () => Promise<void>;
} {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keep-proto-"));
	const sock = path.join(dir, "keep.sock");
	let count = 0;
	const server = net.createServer((conn) => {
		const frames = script[count++];
		conn.once("data", () => {
			if (!frames) {
				conn.destroy();
				return;
			}
			for (const frame of frames) {
				conn.write(JSON.stringify(frame) + "\n");
			}
			// a reply or restart ends the call; after only "accepted", the daemon is gone mid-call
			conn.end();
		});
	});
	server.listen(sock);
	return {
		connections: () => count,
		sock,
		stop: () =>
			new Promise((resolve) => {
				server.close(() => {
					fs.rmSync(dir, { force: true, recursive: true });
					resolve();
				});
			}),
	};
}

describe("at-most-once requests", () => {
	let stop: (() => Promise<void>) | undefined;
	afterEach(async () => {
		await stop?.();
	});
	const noSpawn = () => {
		throw new Error("no daemon should be started");
	};

	it("refuses a socket path too long to connect to", async () => {
		await expect(
			request(
				{ name: "keep_list" },
				{ sock: `/${"x".repeat(110)}/keep.sock`, spawn: noSpawn },
			),
		).rejects.toThrow(/KEEP_MCP_DIR/);
	});

	it("sends again after a restart, which ran nothing", async () => {
		const daemon = fakeDaemon([
			[{ restart: true }],
			[
				{ accepted: true, write: true },
				{ ok: true, result: "done", version: 1 },
			],
		]);
		stop = daemon.stop;
		const reply = await request(
			{ name: "keep_append" },
			{ sock: daemon.sock, spawn: noSpawn },
		);
		expect(reply).toMatchObject({ ok: true, result: "done" });
		expect(daemon.connections()).toBe(2);
	});

	it("never sends a write again once it was accepted", async () => {
		const daemon = fakeDaemon([
			[{ accepted: true, write: true }],
			[{ ok: true, result: "twice!", version: 1 }],
		]);
		stop = daemon.stop;
		await expect(
			request({ name: "keep_append" }, { sock: daemon.sock, spawn: noSpawn }),
		).rejects.toThrow(/Don't retry/);
		expect(daemon.connections()).toBe(1);
	});

	it("sends a read again after the daemon went away mid-call", async () => {
		const daemon = fakeDaemon([
			[{ accepted: true, write: false }],
			[
				{ accepted: true, write: false },
				{ ok: true, result: "read", version: 1 },
			],
		]);
		stop = daemon.stop;
		const reply = await request(
			{ name: "keep_read" },
			{ sock: daemon.sock, spawn: noSpawn },
		);
		expect(reply).toMatchObject({ ok: true, result: "read" });
	});
});

describe(callTool, () => {
	it("throws the daemon's error as the same kind of error", async () => {
		const daemon = fakeDaemon([
			[
				{ accepted: true, write: false },
				{ code: "not_found", error: "No note", ok: false, version: 1 },
			],
		]);
		try {
			await expect(
				callTool("keep_read", {}, "test", { sock: daemon.sock }),
			).rejects.toBeInstanceOf(NotFound);
		} finally {
			await daemon.stop();
		}
	});
});
