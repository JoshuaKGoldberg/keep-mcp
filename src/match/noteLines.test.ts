import { describe, expect, it } from "vitest";

import { Ambiguous } from "../core/errors.ts";
import {
	bareLine,
	insertUnderHeading,
	markDone,
	noteBullet,
	notePick,
	reopen,
} from "./noteLines.ts";

const lines = [
	"Porch",
	"• motion sensor",
	"• lights",
	"",
	"Entry",
	"✓ shelving",
];

describe(bareLine, () => {
	it("drops bullets and check marks, but not a leading number", () => {
		expect(bareLine("• lights")).toBe("lights");
		expect(bareLine("✓ shelving")).toBe("shelving");
		expect(bareLine("  - [x] done")).toBe("done");
		expect(bareLine("-5 degrees")).toBe("-5 degrees");
		expect(bareLine("1.5 cups flour")).toBe("1.5 cups flour");
	});
});

describe(noteBullet, () => {
	it("finds the bullet most lines use", () => {
		expect(noteBullet(["Porch", "• a", "• b", "• c"])).toBe("• ");
		expect(noteBullet(lines)).toBe("• "); // two bullets and a checked line in five lines
		expect(noteBullet(["1. a", "2. b"])).toBe("• ");
		expect(noteBullet(["• Bread", "✓ Milk", "✓ Eggs", "✓ Butter"])).toBe("• ");
		expect(noteBullet(["✓ Milk", "✓ Eggs"])).toBe("• ");
		expect(noteBullet(["Call mom", "Taxes", "✓ Dentist"])).toBe("");
	});
});

describe(markDone, () => {
	it("swaps the bullet for a check mark, and reopen swaps it back", () => {
		expect(markDone("  • lights")).toBe("  ✓ lights");
		expect(reopen("  ✓ lights", "• ")).toBe("  • lights");
	});
});

describe(insertUnderHeading, () => {
	it("adds at the end of the heading's bulleted run", () => {
		const rows = [...lines];
		insertUnderHeading(rows, 0, ["• doorbell"]);
		expect(rows.slice(0, 4)).toEqual([
			"Porch",
			"• motion sensor",
			"• lights",
			"• doorbell",
		]);
	});
});

describe(notePick, () => {
	it("finds a line by its words, done or not", () => {
		expect(notePick(lines, "lights")).toBe(2);
		expect(notePick(lines, "shelving", { done: true })).toBe(5);
	});

	it("refuses an ambiguous line", () => {
		expect(() => notePick(["• red lights", "• blue lights"], "lights")).toThrow(
			Ambiguous,
		);
	});
});
