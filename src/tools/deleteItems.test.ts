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

describe("keep_delete_items", () => {
	it("asks before deleting a look-alike, and a dry run with a token deletes nothing", async () => {
		const list = addList(keep, "Shopping", [
			"Milk (oat, for Sam)",
			"Milk (whole)",
			"Bread",
		]);
		await expect(
			call("keep_delete_items", { items: ["milk"], title: "Shopping" }),
		).rejects.toThrow(/could be/);
		const preview = await call("keep_delete_items", {
			dry_run: true,
			items: ["bread"],
			title: "Shopping",
		});
		await call("keep_delete_items", {
			confirm: preview.confirm_token,
			dry_run: true,
			items: ["bread"],
			title: "Shopping",
		});
		expect(rowsOf(list)).toContain("Bread");
	});

	it("counts sub-items toward the preview", async () => {
		const subs = Array.from({ length: 10 }, (_, x) => `  part ${String(x)}`);
		const list = addList(keep, "Project", ["plan", ...subs]);
		const preview = await call("keep_delete_items", {
			items: ["plan"],
			title: "Project",
		});
		expect(preview).toMatchObject({ count: 11, needs_confirm: true });
		await call("keep_delete_items", {
			confirm: preview.confirm_token,
			items: ["plan"],
			title: "Project",
		});
		expect(rowsOf(list)).toEqual([]);
	});

	it("removes lines from a note", async () => {
		const note = addNote(keep, "Todo", "• call mom\n• taxes");
		expect(
			await call("keep_delete_items", { items: ["taxes"], title: "Todo" }),
		).toMatchObject({ deleted: 1, lines: ["taxes"], type: "note" });
		expect(getModel().noteText(note)).toBe("• call mom");
	});
});

describe("keep_clear_checked", () => {
	it("clears only true repeats with duplicates_only", async () => {
		const list = addList(keep, "Shopping", [
			"Milk",
			"[x] milk",
			"[x] 2 gallons of milk",
			"[x] Bread",
		]);
		await call("keep_clear_checked", {
			duplicates_only: true,
			title: "Shopping",
		});
		expect(rowsOf(list)).toEqual([
			"Milk",
			"[x] 2 gallons of milk",
			"[x] Bread",
		]);
	});
});

describe("keep_clear_checked, with nothing checked", () => {
	it("deletes nothing, and a dry run asks nothing", async () => {
		addList(keep, "Shopping", ["milk"]);
		const preview = await call("keep_clear_checked", {
			dry_run: true,
			title: "Shopping",
		});
		expect(preview).toMatchObject({ count: 0 });
		expect(preview.confirm_token).toBeUndefined();
		const result = await call("keep_clear_checked", { title: "Shopping" });
		expect(result).toMatchObject({ deleted: 0 });
		expect(result.hint).toBeUndefined();
	});
});
