import { beforeEach, describe, expect, it } from "vitest";

import { getModel } from "../state.ts";
import {
	addList,
	call,
	type FakeKeep,
	must,
	rowsOf,
	useFakeKeep,
} from "../testing/fakeKeep.ts";

let keep: FakeKeep;
beforeEach(() => {
	keep = useFakeKeep();
});

describe("keep_check_item", () => {
	it("checks an item with its sub-items, and won't spare a sub-item alone", async () => {
		const list = addList(keep, "Shopping", ["Milk", "  2% for Sam", "Bread"]);
		await expect(
			call("keep_check_item", {
				all_except: ["2% for Sam"],
				title: "Shopping",
			}),
		).rejects.toThrow(/sub-item/);
		await call("keep_check_item", { item: "milk", title: "Shopping" });
		expect(rowsOf(list)).toEqual(["[x] Milk", "  [x] 2% for Sam", "Bread"]);
	});

	it("treats all_except: null as not given", async () => {
		addList(keep, "Shopping", ["Milk"]);
		await expect(
			call("keep_check_item", { all_except: null, title: "Shopping" }),
		).rejects.toThrow(/Give item/);
	});

	it("prefers an exact checked item to a close unchecked one", async () => {
		const list = addList(keep, "Shopping", ["Milk chocolate", "[x] Milk"]);
		await call("keep_check_item", {
			checked: false,
			item: "milk",
			title: "Shopping",
		});
		expect(rowsOf(list)).toEqual(["Milk chocolate", "Milk"]);
	});

	it("marks the list edited when its items change", async () => {
		const list = addList(keep, "Shopping", ["milk"]);
		await call("keep_check_item", { item: "milk", title: "Shopping" });
		expect(
			must(getModel().nodes.get(list.id)).timestamps?.userEdited,
		).toBeDefined();
	});
});
