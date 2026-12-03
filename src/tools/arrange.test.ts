import { beforeEach, describe, expect, it } from "vitest";

import {
	addList,
	call,
	type FakeKeep,
	rowsOf,
	useFakeKeep,
} from "../testing/fakeKeep.ts";

let keep: FakeKeep;
beforeEach(() => {
	keep = useFakeKeep();
});

describe("keep_move_item", () => {
	it("moves an item to the top, or with its sub-items to another list", async () => {
		const list = addList(keep, "Shopping", ["milk", "bread", "  rye", "eggs"]);
		const other = addList(keep, "Costco", ["paper towels"]);
		await call("keep_move_item", {
			item: "eggs",
			position: "top",
			title: "Shopping",
		});
		expect(rowsOf(list)).toEqual(["eggs", "milk", "bread", "  rye"]);
		await call("keep_move_item", {
			item: "bread",
			title: "Shopping",
			to_list: "Costco",
		});
		expect(rowsOf(list)).toEqual(["eggs", "milk"]);
		expect(rowsOf(other)).toEqual(["bread", "  rye", "paper towels"]);
	});
});

describe("keep_reorder", () => {
	it("puts named items first and sorts", async () => {
		const list = addList(keep, "Shopping", ["milk", "apples", "bread"]);
		const result = await call("keep_reorder", {
			order: ["bread"],
			title: "Shopping",
		});
		expect(result.in).toBe("Shopping");
		expect(rowsOf(list)).toEqual(["bread", "milk", "apples"]);
		await call("keep_reorder", { sort: "alpha", title: "Shopping" });
		expect(rowsOf(list)).toEqual(["apples", "bread", "milk"]);
	});
});

describe("keep_edit_item", () => {
	it("changes text, indents and dedents", async () => {
		const list = addList(keep, "Shopping", ["eggs", "baking", "flour"]);
		await call("keep_edit_item", {
			item: "eggs",
			text: "eggs (2 dozen)",
			title: "Shopping",
		});
		await call("keep_edit_item", {
			indent_under: "baking",
			item: "flour",
			title: "Shopping",
		});
		expect(rowsOf(list)).toEqual(["eggs (2 dozen)", "baking", "  flour"]);
		await call("keep_edit_item", {
			dedent: true,
			item: "flour",
			title: "Shopping",
		});
		expect(rowsOf(list)).toEqual(["eggs (2 dozen)", "baking", "flour"]);
	});

	it("unchecks a checked item that an unchecked one goes under", async () => {
		const list = addList(keep, "Shopping", ["[x] baking", "flour"]);
		await call("keep_edit_item", {
			indent_under: "baking",
			item: "flour",
			title: "Shopping",
		});
		expect(rowsOf(list)).toEqual(["baking", "  flour"]);
	});
});
