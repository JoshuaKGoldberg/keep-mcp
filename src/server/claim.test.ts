import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { claimSocket } from "./claim.ts";

/** A process id no process has (pids stay well below this). */
const DEAD_PID = 99_999_999;

const servers: net.Server[] = [];
afterEach(() => {
	for (const server of servers.splice(0)) {
		server.close();
	}
});

function paths(): { lock: string; sock: string } {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keep-claim-"));
	return {
		lock: path.join(dir, "claim.lock"),
		sock: path.join(dir, "keep.sock"),
	};
}

function server(): net.Server {
	const made = net.createServer();
	servers.push(made);
	return made;
}

describe(claimSocket, () => {
	it("claims a free socket, and leaves a live daemon's alone", async () => {
		const where = paths();
		expect(await claimSocket(server(), where)).toBeTypeOf("number");
		expect(await claimSocket(server(), where)).toBeUndefined();
		expect(fs.existsSync(where.lock)).toBe(false);
	});

	it("takes over a lock left by a daemon that died while claiming", async () => {
		const where = paths();
		fs.mkdirSync(where.lock);
		fs.writeFileSync(path.join(where.lock, "pid"), String(DEAD_PID));
		expect(await claimSocket(server(), where)).toBeTypeOf("number");
	});

	it("lets only one of two daemons starting together claim", async () => {
		const where = paths();
		const results = await Promise.all([
			claimSocket(server(), where),
			claimSocket(server(), where),
		]);
		expect(results.filter((r) => r !== undefined)).toHaveLength(1);
	});

	it("takes over an old lock even if its pid now belongs to a live process", async () => {
		const where = paths();
		fs.mkdirSync(where.lock);
		fs.writeFileSync(path.join(where.lock, "pid"), String(process.ppid));
		const old = new Date(Date.now() - 60_000);
		fs.utimesSync(where.lock, old, old);
		expect(await claimSocket(server(), where)).toBeTypeOf("number");
	});
});
