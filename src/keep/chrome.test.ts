import { describe, expect, it } from "vitest";

import { chromeCommand } from "./chrome.ts";

const base = {
	devtools: "http://localhost:9333",
	find: (candidate: string) =>
		candidate.includes("Google Chrome") || candidate === "chromium"
			? `/found/${candidate}`
			: undefined,
	platform: "darwin" as const,
	profile: "/state/chrome",
};

describe(chromeCommand, () => {
	it("uses config.json's chromeStart as given", () => {
		expect(
			chromeCommand({ ...base, chromeStart: ["/bin/start.sh", "start"] }),
		).toEqual(["/bin/start.sh", "start"]);
	});

	it("starts the Chrome it finds with its own profile on the DevTools port", () => {
		expect(chromeCommand(base)).toEqual([
			"/found//Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			"--remote-debugging-port=9333",
			"--user-data-dir=/state/chrome",
			"--no-first-run",
			"--no-default-browser-check",
			"https://keep.google.com/",
		]);
		expect(chromeCommand({ ...base, platform: "linux" })?.[0]).toBe(
			"/found/chromium",
		);
	});

	it("starts nothing for DevTools on another computer, or with no Chrome found", () => {
		expect(
			chromeCommand({ ...base, devtools: "http://10.0.0.5:9333" }),
		).toBeUndefined();
		expect(chromeCommand({ ...base, platform: "win32" })).toBeUndefined();
		expect(chromeCommand({ ...base, find: () => undefined })).toBeUndefined();
	});
});
