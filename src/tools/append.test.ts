import { beforeEach, describe, expect, it } from "vitest";

import { getModel } from "../state.ts";
import {
	addList,
	addNote,
	call,
	type FakeKeep,
	rowsOf,
	useFakeKeep,
} from "../testing/fakeKeep.ts";

let keep: FakeKeep;
beforeEach(() => {
	keep = useFakeKeep();
});

describe("keep_append", () => {
	it("skips what's there, brings back what was checked, and adds the rest", async () => {
		const list = addList(keep, "Shopping", ["Milk", "[x] Bananas"]);
		const result = await call("keep_append", {
			lines: ["milk", "banana", "bread"],
			title: "Shopping",
		});
		expect(result).toMatchObject({
			added: ["bread"],
			already: ["milk"],
			re_added: ["banana"],
		});
		expect(rowsOf(list)).toEqual(["Milk", "Bananas", "bread"]);
	});

	it("treats amounts as the same item, unless asked to change them", async () => {
		const list = addList(keep, "Shopping", ["Milk"]);
		expect(
			await call("keep_append", {
				lines: ["2 gallons of milk"],
				title: "Shopping",
			}),
		).toMatchObject({ hint: expect.stringContaining("merge_quantity") });
		await call("keep_append", {
			lines: ["2 gallons of milk"],
			merge_quantity: true,
			title: "Shopping",
		});
		expect(rowsOf(list)).toEqual(["2 gallons of milk"]);
	});

	it("won't nest under a sub-item", async () => {
		addList(keep, "Shopping", ["Paint", "  white", "Bread"]);
		await expect(
			call("keep_append", {
				lines: ["brush"],
				title: "Shopping",
				under: "white",
			}),
		).rejects.toThrow(/one level/);
	});

	it("adds to a note in its bullet style, under a heading", async () => {
		const note = addNote(
			keep,
			"House",
			"Kitchen\n• faucet\n• light bulbs\n\nGarage\n• shelving",
		);
		await call("keep_append", {
			lines: ["doorbell"],
			title: "House",
			under: "kitchen",
		});
		expect(getModel().noteText(note)).toBe(
			"Kitchen\n• faucet\n• light bulbs\n• doorbell\n\nGarage\n• shelving",
		);
	});
});
