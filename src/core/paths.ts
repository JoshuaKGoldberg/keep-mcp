import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = os.homedir();

/** Where state lives; KEEP_MCP_DIR points a development copy somewhere else. Each file has one owner, noted below. */
const DIR =
	process.env.KEEP_MCP_DIR ?? path.join(home, ".local/share/keep-mcp");
export const RUN = path.join(DIR, "run");
/** The daemon's socket, and the lock taken while claiming it (server/claim.ts). */
export const SOCK = path.join(RUN, "keep.sock");
export const CLAIM_LOCK = path.join(RUN, "claim.lock");
/** Keep web's public API key (keep/browser.ts). Not a secret, but kept private anyway. */
export const STATE = path.join(DIR, "state.json");
/** Every change these tools made, for keep_undo and keep_history (keep/changeLog.ts). */
export const CHANGES = path.join(DIR, "changes.jsonl");
/** Saved names for reading a list a particular way (keep/presetStore.ts). */
export const PRESETS = path.join(DIR, "presets.json");
/** Every note as of the last sync, so a new daemon starts warm (keep/model.ts). */
export const CACHE = path.join(DIR, "cache.json");
/** List items checked, added or deleted, as syncs noticed them; Keep keeps no times for items (keep/activity.ts). */
export const ACTIVITY = path.join(DIR, "activity.jsonl");
/** macOS's own place for logs, and the state folder elsewhere. */
export const LOG =
	process.env.KEEP_MCP_LOG ??
	(process.platform === "darwin"
		? path.join(home, "Library/Logs/keep-mcp.log")
		: path.join(DIR, "keep-mcp.log"));

/** The optional settings in config.json, beside the state (see the README). */
export interface Config {
	/** A command that starts the Chrome to use, instead of keep-mcp starting one with its own profile. */
	chromeStart?: string[];
	/** That Chrome's DevTools address. */
	devtools?: string;
	/** The Node the Python client starts the daemon with, when its PATH has none (python/keep_mcp.py reads it). */
	node?: string;
}

/** config.json, read once; a missing or unreadable file means the defaults. */
export const CONFIG: Config = (() => {
	try {
		return JSON.parse(
			fs.readFileSync(path.join(DIR, "config.json"), "utf8"),
		) as Config;
	} catch {
		return {};
	}
})();

/** The Chrome's DevTools, which only processes on this computer can reach. */
export const CDP_HTTP =
	process.env.KEEP_MCP_CDP ?? CONFIG.devtools ?? "http://localhost:9333";
/** The Chrome profile keep-mcp starts when no chromeStart is set: sign in to Google there once. */
export const CHROME_PROFILE = path.join(DIR, "chrome");

export const KEEP_ORIGIN = "https://keep.google.com";
export const API = "https://notes-pa.clients6.google.com/notes/v1/";
/** A small page on Keep's API origin, so requests from it carry Google's cookies. */
export const PROXY =
	"https://notes-pa.clients6.google.com/static/proxy.html?usegapi=1";
