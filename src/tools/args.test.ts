import { describe, expect, it, vi } from "vitest";

import { KeepError } from "../core/errors.ts";
import { colorValue, parseDateArg, parsePosition } from "./args.ts";

describe(parseDateArg, () => {
	it("reads relative dates back from now", () => {
		vi.useFakeTimers({ now: new Date("2026-12-01T12:00:00Z") });
		try {
			expect(parseDateArg("7d").toISOString()).toBe("2026-11-24T12:00:00.000Z");
			expect(parseDateArg(" 12 h ").toISOString()).toBe(
				"2026-12-01T00:00:00.000Z",
			);
			expect(parseDateArg("2w").toISOString()).toBe("2026-11-17T12:00:00.000Z");
		} finally {
			vi.useRealTimers();
		}
	});

	it("reads a day as local midnight, and refuses what isn't a date", () => {
		const day = parseDateArg("2026-11-30");
		expect([
			day.getFullYear(),
			day.getMonth(),
			day.getDate(),
			day.getHours(),
		]).toEqual([2026, 10, 30, 0]);
		expect(() => parseDateArg("last week")).toThrow(KeepError);
	});
});

describe(colorValue, () => {
	it("takes the user's names, aliases and Keep's own names", () => {
		expect(colorValue("Dark Blue")).toBe("CERULEAN");
		expect(colorValue("grey")).toBe("GRAY");
		expect(colorValue("white")).toBe("DEFAULT");
		expect(colorValue("teal")).toBe("TEAL");
		expect(colorValue("CERULEAN")).toBe("CERULEAN");
	});

	it("lists the colors when it doesn't know one", () => {
		expect(() => colorValue("mauve")).toThrow(/Colors: blue/);
	});
});

describe(parsePosition, () => {
	it("takes top, bottom and 0-based indexes, as numbers or digits", () => {
		expect(parsePosition(undefined)).toBe("top");
		expect(parsePosition("bottom")).toBe("bottom");
		expect(parsePosition(3)).toBe(3);
		expect(parsePosition("2")).toBe(2);
		expect(() => parsePosition("second")).toThrow(KeepError);
		expect(() => parsePosition(-1)).toThrow(KeepError);
	});
});
