import { beforeEach, describe, expect, it } from "vitest";

import {
	addList,
	addNote,
	call,
	callRows,
	type FakeKeep,
	useFakeKeep,
} from "../testing/fakeKeep.ts";

let keep: FakeKeep;
beforeEach(() => {
	keep = useFakeKeep();
});

describe("keep_read", () => {
	it("reads a list's open items, and a preset's view of it", async () => {
		addList(keep, "Shopping", ["milk", "paper towels", "[x] bread"]);
		expect(await call("keep_read", { title: "shopping" })).toMatchObject({
			checked_count: 1,
			items: ["milk", "paper towels"],
		});
		await call("keep_preset", {
			action: "set",
			categories: ["dairy & eggs"],
			name: "dairy",
			title: "Shopping",
		});
		expect(await call("keep_read", { title: "dairy" })).toMatchObject({
			items: ["milk"],
			preset: "dairy",
		});
	});

	it("lets a note titled like a preset win, for reads and writes alike", async () => {
		addList(keep, "Shopping", ["milk"]);
		const dairy = addNote(keep, "Dairy", "farm visit");
		await call("keep_preset", {
			action: "set",
			name: "dairy",
			title: "Shopping",
		});
		expect(await call("keep_read", { title: "dairy" })).toMatchObject({
			id: dairy.id,
		});
		expect(
			await call("keep_append", { lines: ["cheese"], title: "dairy" }),
		).toMatchObject({ to: "Dairy" });
	});
});

describe("keep_search", () => {
	it("finds words in titles, items and note text, with filters", async () => {
		addList(keep, "Shopping", ["Domino brown sugar"]);
		addNote(keep, "Baking", "Cookies need brown sugar and butter");
		addNote(keep, "Ideas", "nothing here");
		const rows = await callRows("keep_search", { text: "brown sugars" });
		expect(rows.map((r) => r.title).sort()).toEqual(["Baking", "Shopping"]);
		expect(rows.find((r) => r.title === "Shopping")?.matching_items).toEqual([
			"Domino brown sugar",
		]);
		expect(
			await callRows("keep_search", { text: "sugar", type: "note" }),
		).toHaveLength(1);
	});
});

describe("keep_find_item", () => {
	it("says whether something is on a list now", async () => {
		addList(keep, "Shopping", ["Domino dark brown sugar", "[x] Eggs"]);
		expect(
			await call("keep_find_item", { query: "brown sugar" }),
		).toMatchObject({
			on_a_list_now: true,
		});
		expect(await call("keep_find_item", { query: "eggs" })).toMatchObject({
			on_a_list_now: false,
		});
	});
});
