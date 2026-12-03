/** Starting the Chrome that keep-mcp works through, when its DevTools don't answer. */
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { CDP_HTTP, CHROME_PROFILE, CONFIG } from "../core/paths.ts";

/** Where Chrome (or Chromium) usually is, by platform: absolute paths, or names to look up on PATH. */
const CANDIDATES: Partial<Record<NodeJS.Platform, string[]>> = {
	darwin: [
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		path.join(
			os.homedir(),
			"Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		),
		"/Applications/Chromium.app/Contents/MacOS/Chromium",
	],
	linux: [
		"google-chrome",
		"google-chrome-stable",
		"chromium",
		"chromium-browser",
	],
};

/**
 * The command that starts a Chrome for keep-mcp: config.json's chromeStart, or else the Chrome found here with its
 * own profile and DevTools on the configured port. Undefined when there's no Chrome to start, or DevTools are
 * configured somewhere other than this computer (which keep-mcp can't start a Chrome on).
 */
export function chromeCommand(options: {
	chromeStart?: string[];
	devtools: string;
	find: (candidate: string) => string | undefined;
	platform: NodeJS.Platform;
	profile: string;
}): string[] | undefined {
	if (options.chromeStart?.length) {
		return options.chromeStart;
	}
	const url = URL.canParse(options.devtools)
		? new URL(options.devtools)
		: undefined;
	if (!url || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) {
		return undefined;
	}
	const chrome = (CANDIDATES[options.platform] ?? [])
		.map(options.find)
		.find((found) => found !== undefined);
	return chrome
		? [
				chrome,
				`--remote-debugging-port=${url.port || "80"}`,
				`--user-data-dir=${options.profile}`,
				"--no-first-run",
				"--no-default-browser-check",
				"https://keep.google.com/",
			]
		: undefined;
}

/** Starts the Chrome, waiting at most timeoutMs for a chromeStart command to finish; false if there's none to start. */
export async function startChrome(timeoutMs: number): Promise<boolean> {
	const command = chromeCommand({
		chromeStart: CONFIG.chromeStart,
		devtools: CDP_HTTP,
		find: findExecutable,
		platform: process.platform,
		profile: CHROME_PROFILE,
	});
	if (!command) {
		return false;
	}
	const [file = "", ...args] = command;
	if (CONFIG.chromeStart?.length) {
		// a script such as one that starts a shared Chrome: it returns once Chrome is up
		await new Promise<void>((resolve) => {
			execFile(file, args, { timeout: timeoutMs }, () => {
				resolve();
			});
		});
	} else {
		fs.mkdirSync(CHROME_PROFILE, { mode: 0o700, recursive: true });
		spawn(file, args, { detached: true, stdio: "ignore" }).unref();
	}
	return true;
}

/** An absolute path if that file exists, or a name's first match on PATH. */
function findExecutable(candidate: string): string | undefined {
	const paths = path.isAbsolute(candidate)
		? [candidate]
		: (process.env.PATH ?? "")
				.split(path.delimiter)
				.filter(Boolean)
				.map((dir) => path.join(dir, candidate));
	return paths.find((file) => {
		try {
			fs.accessSync(file, fs.constants.X_OK);
			return true;
		} catch {
			return false;
		}
	});
}
