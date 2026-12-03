import { beforeEach, describe, expect, it } from "vitest";

import { trashed } from "../keep/nodes.ts";
import { getModel } from "../state.ts";
import {
	addNote,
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

describe("keep_convert", () => {
	it("keeps numbers that look like bullets", async () => {
		addNote(keep, "Recipe", "- 1.5 cups flour\n-5 degrees\n• salt");
		const result = await call("keep_convert", { title: "Recipe", to: "list" });
		const list = getModel().nodes.get(String(result.new_id));
		expect(list && rowsOf(list)).toEqual([
			"1.5 cups flour",
			"-5 degrees",
			"salt",
		]);
	});
});

describe("keep_update_note", () => {
	it("clears a note's text, and says when a note to restore isn't in the trash", async () => {
		const note = addNote(keep, "Shopping", "live");
		await expect(
			call("keep_update_note", { title: "Shopping" }),
		).rejects.toThrow(/Nothing to change/);
		await call("keep_update_note", {
			pinned: true,
			text: "",
			title: "Shopping",
		});
		expect(getModel().noteText(note)).toBe("live"); // a stray blank beside another change
		await call("keep_update_note", { text: "", title: "Shopping" });
		expect(getModel().noteText(note)).toBe("");
		expect(
			await call("keep_update_note", { title: "shopping", trashed: false }),
		).toEqual({ hint: '"Shopping" isn\'t in the trash.', title: "Shopping" });
	});

	it("restores a trashed note before a live one by the same name, and can clear a title", async () => {
		const live = addNote(keep, "Ideas", "live");
		const old = addNote(keep, "Ideas", "old", { id: "note-old" });
		await call("keep_update_note", { title: old.id, trashed: true });
		expect(
			await call("keep_update_note", { title: "ideas", trashed: false }),
		).toMatchObject({ trashed: false });
		expect(trashed(must(getModel().nodes.get(old.id)))).toBe(false);
		await call("keep_update_note", { new_title: "", title: live.id });
		expect(getModel().nodes.get(live.id)?.title).toBe("");
	});

	it("replaces with nothing", async () => {
		const note = addNote(keep, "Note", "keep this, drop this");
		await call("keep_update_note", {
			find: ", drop this",
			replace: "",
			title: "Note",
		});
		expect(getModel().noteText(note)).toBe("keep this");
	});
});

describe("keep_labels", () => {
	it("makes, counts, renames and deletes labels, logging each", async () => {
		addNote(keep, "Trip", "x");
		await call("keep_update_note", { add_labels: ["travel"], title: "Trip" });
		expect(await call("keep_labels", {})).toEqual({
			labels: [{ name: "travel", notes: 1 }],
		});
		await call("keep_labels", {
			action: "rename",
			name: "travel",
			new_name: "Trips",
		});
		const preview = await call("keep_labels", {
			action: "delete",
			name: "trips",
		});
		expect(preview).toMatchObject({ count: 1, needs_confirm: true });
		await call("keep_labels", {
			action: "delete",
			confirm: preview.confirm_token,
			name: "trips",
		});
		expect(await call("keep_labels", {})).toEqual({ labels: [] });
		const { changes } = await call("keep_history", {});
		expect(changes).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					summary: 'deleted label "Trips"',
					undoable: false,
				}),
			]),
		);
	});
});
