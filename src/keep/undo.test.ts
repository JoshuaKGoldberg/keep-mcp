import { beforeEach, describe, expect, it } from "vitest";

import { getChanges, getModel } from "../state.ts";
import {
	addList,
	call,
	type FakeKeep,
	must,
	rowsOf,
	useFakeKeep,
} from "../testing/fakeKeep.ts";
import { trashed } from "./nodes.ts";
import { IdMap } from "./undo.ts";

let keep: FakeKeep;
beforeEach(() => {
	keep = useFakeKeep();
});

describe("keep_undo", () => {
	it("undoes this conversation's last change, and refuses another conversation's without a token", async () => {
		const list = addList(keep, "Shopping", ["milk", "bread"]);
		await call("keep_check_item", { item: "milk", title: "Shopping" });
		await expect(call("keep_undo", {}, "cc:2")).rejects.toThrow(
			/hasn't changed Keep/,
		);
		const preview = await call("keep_undo", { any_caller: true }, "cc:2");
		expect(preview.needs_confirm).toBe(true);
		await call("keep_undo", {});
		expect(rowsOf(list)).toEqual(["milk", "bread"]);
	});

	it("leaves alone a note it made that's been edited since, and keeps what's in a note it trashes", async () => {
		const made = await call("keep_create", {
			body: "first line",
			title: "Trip ideas",
		});
		const note = must(getModel().nodes.get(String(made.id)));
		const text = must(getModel().textNode(note));
		await call("keep_create", { body: "x", title: "Second" });
		await call("keep_undo", {}); // undoes "Second": trashed, with its text kept
		const second = getModel()
			.top({ trashed: true })
			.find((n) => n.title === "Second");
		expect(second && getModel().noteText(second)).toBe("x");
		text.text = "The user typed this"; // edited since it was made
		const result = await call("keep_undo", {});
		expect(result.left_alone).toEqual([
			expect.stringContaining("changed since it was made"),
		]);
		expect(getModel().noteText(note)).toBe("The user typed this");
		expect(trashed(note)).toBe(false);
	});

	it("follows remade ids across the steps of one undo", async () => {
		const list = addList(keep, "Shopping", ["milk", "bread"]);
		await call("keep_edit_item", {
			item: "milk",
			text: "oat milk",
			title: "Shopping",
		});
		await call("keep_delete_items", { items: ["oat milk"], title: "Shopping" });
		await call("keep_undo", { steps: 2 });
		expect(rowsOf(list)).toEqual(["milk", "bread"]);
	});

	it("can be tried again after it failed before reaching Keep", async () => {
		const list = addList(keep, "Shopping", ["milk"]);
		await call("keep_check_item", { item: "milk", title: "Shopping" });
		keep.failNext = true;
		await expect(call("keep_undo", {})).rejects.toThrow();
		await call("keep_undo", {});
		expect(rowsOf(list)).toEqual(["milk"]);
	});
});

describe("keep_undo, undone", () => {
	it("puts a change back when its undo is undone, and says so in the history", async () => {
		const list = addList(keep, "Shopping", ["milk"]);
		await call("keep_check_item", { item: "milk", title: "Shopping" });
		const undo = await call("keep_undo", {});
		const [undone] = undo.undone as { undo_seq: number }[];
		await call("keep_undo", { seq: must(undone).undo_seq });
		expect(rowsOf(list)).toEqual(["[x] milk"]);
		const { changes } = await call("keep_history", {});
		const bySeq = new Map(
			(changes as { seq: number; undid?: number; undone?: boolean }[]).map(
				(c) => [c.seq, c],
			),
		);
		expect(bySeq.get(1)?.undone).toBeUndefined(); // the check stands again
		expect(bySeq.get(2)).toMatchObject({ undid: 1, undone: true });
	});

	it("reports a change with nothing left to put back as not undone, so it can be tried again", async () => {
		const list = addList(keep, "Shopping", ["milk"]);
		await call("keep_check_item", { item: "milk", title: "Shopping" });
		const [milk] = getModel().itemNodes(list);
		must(milk).checked = false; // unchecked elsewhere since
		const result = await call("keep_undo", {});
		expect(result.undone).toEqual([]);
		expect(result.not_undone).toEqual([expect.objectContaining({ seq: 1 })]);
		expect(getChanges().entries().at(-1)).toMatchObject({
			partial: true,
			undid: 1,
		});
	});

	it("moves on past a change it couldn't undo", async () => {
		const list = addList(keep, "Shopping", ["milk", "eggs"]);
		await call("keep_check_item", { item: "milk", title: "Shopping" });
		await call("keep_check_item", { item: "eggs", title: "Shopping" });
		await call("keep_undo", {}); // eggs
		const [milk] = getModel().itemNodes(list);
		must(milk).checked = false; // unchecked elsewhere since
		expect((await call("keep_undo", {})).not_undone).toHaveLength(1);
		await expect(call("keep_undo", {})).rejects.toThrow(/hasn't changed Keep/);
		expect(rowsOf(list)).toEqual(["milk", "eggs"]);
	});

	it("leaves a list it made alone once someone else added to it", async () => {
		await call("keep_create", { items: ["chips"], title: "Party" });
		await call("keep_append", { lines: ["salsa"], title: "Party" }, "cc:2");
		const result = await call("keep_undo", {});
		expect(result.left_alone).toEqual([
			expect.stringContaining("changed since it was made"),
		]);
		const party = must(
			getModel()
				.top()
				.find((n) => n.title === "Party"),
		);
		expect(rowsOf(party)).toEqual(["chips", "salsa"]);
	});
});

describe("keep_undo, sub-items", () => {
	it("brings back a sub-item at the top level when the item it was under is gone, and says so", async () => {
		const list = addList(keep, "Dinner plans", ["Dinner", "  Pasta"]);
		await call("keep_delete_items", {
			items: ["pasta"],
			title: "Dinner plans",
		});
		await call("keep_delete_items", {
			items: ["dinner"],
			title: "Dinner plans",
		});
		const result = await call("keep_undo", { seq: 1 });
		expect(result.left_alone).toEqual([
			expect.stringContaining("back at the top level"),
		]);
		expect(rowsOf(list)).toEqual(["Pasta"]);
		const pasta = must(getModel().itemNodes(list)[0]);
		expect(pasta.superListItemId).toBeNull();
	});

	it("undoes an append whose parent item was deleted and brought back since", async () => {
		const list = addList(keep, "Dinner plans", ["Dinner"]);
		await call("keep_append", {
			lines: ["Pasta"],
			title: "Dinner plans",
			under: "dinner",
		});
		await call("keep_delete_items", {
			items: ["dinner"],
			title: "Dinner plans",
		});
		await call("keep_undo", {}); // Dinner and Pasta back, under new ids
		const result = await call("keep_undo", { seq: 1 });
		expect(result.left_alone).toBeUndefined();
		expect(rowsOf(list)).toEqual(["Dinner"]);
	});

	it("won't put an item back under one that has become a sub-item", async () => {
		const list = addList(keep, "Plans", ["Y", "  X", "Z"]);
		await call("keep_edit_item", { dedent: true, item: "x", title: "Plans" });
		await call("keep_edit_item", {
			indent_under: "z",
			item: "y",
			title: "Plans",
		});
		const result = await call("keep_undo", { seq: 1 });
		expect(result.left_alone).toEqual([
			expect.stringContaining("is a sub-item now"),
		]);
		expect(rowsOf(list).sort()).toEqual(["  Y", "X", "Z"]);
	});

	it("won't put an item with sub-items of its own back under another", async () => {
		const list = addList(keep, "Plans", ["Y", "  X", "W"]);
		await call("keep_edit_item", { dedent: true, item: "x", title: "Plans" });
		await call("keep_edit_item", {
			indent_under: "x",
			item: "w",
			title: "Plans",
		});
		const result = await call("keep_undo", { seq: 1 });
		expect(result.left_alone).toEqual([
			expect.stringContaining("sub-items of its own"),
		]);
		expect(rowsOf(list)).toHaveLength(3);
	});
});

describe(IdMap, () => {
	it("follows ids through several remakes, and stops at a cycle", () => {
		const ids = new IdMap();
		ids.add(new Map([["a", "b"]]));
		ids.add(new Map([["b", "c"]]));
		expect(ids.follow("a")).toBe("c");
		expect(ids.follow("x")).toBe("x");
		ids.add(new Map([["c", "a"]]));
		expect(ids.follow("a")).toBe("a"); // round the cycle once, then stop
	});
});
