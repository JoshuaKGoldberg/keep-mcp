/** Claiming the daemon's socket, so one daemon at a time listens on it. */
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";

import { CLAIM_LOCK, SOCK } from "../core/paths.ts";
import { pidAlive, sleep } from "../core/util.ts";

/** How often to look at someone else's claim lock again. */
const CLAIM_POLL_MS = 50;
/**
 * A claim lock older than this is abandoned, whoever's pid it holds (claiming takes milliseconds; the lock outlives
 * reboots, and pids get reused). A younger one is abandoned once its claimer is gone.
 */
const STALE_CLAIM_MS = 10_000;
const CLAIM_OWNER = "pid";

/**
 * Listen on the shared socket path, or return undefined if another daemon already does. Claiming happens under a
 * lock directory holding the claimer's pid, so two daemons started together can't both claim (and a lock left by a
 * dead daemon is taken over); each binds its own path and renames it into place, so a stale socket file never blocks
 * a new daemon.
 */
export async function claimSocket(
	server: net.Server,
	paths: { lock: string; sock: string } = { lock: CLAIM_LOCK, sock: SOCK },
): Promise<number | undefined> {
	const { lock, sock } = paths;
	fs.mkdirSync(path.dirname(sock), { mode: 0o700, recursive: true });
	return withClaimLock(lock, async () => {
		if (await answering(sock)) {
			return undefined;
		}
		const own = `${sock}.${String(process.pid)}`;
		fs.rmSync(own, { force: true });
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(own, () => {
				server.off("error", reject);
				resolve();
			});
		});
		fs.chmodSync(own, 0o600);
		fs.renameSync(own, sock);
		return fs.statSync(sock).ino;
	});
}

/** Whether a live daemon answers on the socket. */
function answering(sock: string): Promise<boolean> {
	return new Promise((resolve) => {
		const probe = net.createConnection(sock);
		probe.once("connect", () => {
			probe.destroy();
			resolve(true);
		});
		probe.once("error", () => {
			resolve(false);
		});
	});
}

/** Whether the claim lock was left by a daemon that died while claiming (or before it could write its pid). */
function claimAbandoned(lock: string): boolean {
	const made = fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
	if (made === undefined) {
		return false; // gone already: try to claim again
	}
	if (Date.now() - made > STALE_CLAIM_MS) {
		return true; // claiming takes milliseconds: an old lock's pid may since belong to another process
	}
	const owner = claimOwner(lock);
	return owner !== undefined && !pidAlive(owner);
}

/** The pid written in a claim lock, if any. */
function claimOwner(lock: string): number | undefined {
	try {
		return (
			Number(fs.readFileSync(`${lock}/${CLAIM_OWNER}`, "utf8")) || undefined
		);
	} catch {
		return undefined;
	}
}

/** Remove the claim lock, if it's still ours. */
function releaseClaimLock(lock: string): void {
	if (claimOwner(lock) === process.pid) {
		fs.rmSync(lock, { force: true, recursive: true });
	}
}

/** Take the claim lock (a directory, made atomically, holding the claimer's pid); an abandoned lock is taken over. */
async function takeClaimLock(lock: string): Promise<void> {
	for (;;) {
		try {
			fs.mkdirSync(lock);
			fs.writeFileSync(`${lock}/${CLAIM_OWNER}`, String(process.pid));
			return;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
				throw error;
			}
		}
		if (claimAbandoned(lock)) {
			takeOver(lock);
		} else {
			await sleep(CLAIM_POLL_MS);
		}
	}
}

/**
 * Take over an abandoned claim lock: rename it aside (only one daemon's rename can win), then remove it, unless it
 * turns out a live daemon had just claimed it afresh, which gets it back. (Should two daemons still claim together,
 * the socket's inode settles it: the one whose socket was replaced stops.)
 */
function takeOver(lock: string): void {
	const aside = `${lock}.stale-${String(process.pid)}`;
	try {
		fs.renameSync(lock, aside);
	} catch {
		return; // another daemon took it over first
	}
	if (!claimAbandoned(aside)) {
		// what we moved aside is a live claim made since we looked: give it back
		try {
			fs.renameSync(aside, lock);
			return;
		} catch {
			// a third daemon claimed meanwhile; the socket check covers this
		}
	}
	fs.rmSync(aside, { force: true, recursive: true });
}

/** Hold the claim lock while running fn. */
async function withClaimLock<T>(
	lock: string,
	fn: () => Promise<T>,
): Promise<T> {
	await takeClaimLock(lock);
	try {
		return await fn();
	} finally {
		releaseClaimLock(lock);
	}
}
