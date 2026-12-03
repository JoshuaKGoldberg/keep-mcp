import { beforeEach, describe, expect, it } from "vitest";

import { Ambiguous, NotFound } from "../core/errors.ts";
import { setTrashed } from "../keep/nodes.ts";
import {
	addList,
	addNote,
	type FakeKeep,
	useFakeKeep,
} from "../testing/fakeKeep.ts";
import { pick, resolve } from "./resolve.ts";

let keep: FakeKeep;
beforeEach(() => {
	keep = useFakeKeep();
});

describe(pick, () => {
	it("prefers an unchecked item over many checked duplicates", () => {
		const list = addList(keep, "Shopping", [
			"Lettuce",
			"[x] Lettuce",
			"[x] Lettuce",
			"[x] Coffee beans",
		]);
		expect(pick(list, "the lettuce").checked).toBe(false);
	});

	it("collapses repeats of one checked item into one candidate", () => {
		const list = addList(keep, "Shopping", [
			"[x] Blueberries",
			"[x] Blueberries",
			"Bread",
		]);
		expect(pick(list, "blueberry").text).toBe("Blueberries");
	});

	it("refuses look-alikes and says when nothing matches", () => {
		const list = addList(keep, "Shopping", [
			"Milk (oat, for Sam)",
			"Milk (whole)",
			"Bread",
		]);
		expect(() => pick(list, "milk")).toThrow(Ambiguous);
		expect(() => pick(list, "socks")).toThrow(NotFound);
	});
});

describe(resolve, () => {
	it("finds notes the way the user names them", () => {
		addList(keep, "Shopping", []);
		addList(keep, "To do", []);
		addNote(keep, "House Todo", "x");
		expect(resolve("my shopping list").title).toBe("Shopping");
		expect(resolve("grocery list").title).toBe("Shopping");
		expect(resolve("todo").title).toBe("To do");
	});

	it("prefers the plain title among titles holding the words", () => {
		addList(keep, "Shopping", []);
		addList(keep, "Costco shopping", []);
		expect(resolve("shopping").title).toBe("Shopping");
	});

	it("asks which list for a generic name, and lists candidates when several fit", () => {
		addList(keep, "Shopping", []);
		addNote(keep, "House Todo", "x");
		addNote(keep, "House Details", "y");
		expect(() => resolve("my list")).toThrow(/Which list/);
		expect(() => resolve("house")).toThrow(Ambiguous);
	});

	it("restoring looks in the trash first, but a better match elsewhere still wins", () => {
		const live = addNote(keep, "Shopping", "live");
		const old = addNote(keep, "Shopping old", "trashed");
		setTrashed(old, true);
		expect(resolve("shopping", { restoring: true })).toBe(live);
		expect(resolve("shopping old", { restoring: true })).toBe(old);
		const twin = addNote(keep, "Shopping", "trashed twin");
		setTrashed(twin, true);
		expect(resolve("shopping", { restoring: true })).toBe(twin);
	});
});
