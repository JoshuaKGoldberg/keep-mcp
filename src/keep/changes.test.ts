import { beforeEach, describe, expect, it } from "vitest";

import { KeepError } from "../core/errors.ts";
import { getChanges, getModel } from "../state.ts";
import {
	addList,
	type FakeKeep,
	must,
	useFakeKeep,
} from "../testing/fakeKeep.ts";
import { commit, Tx } from "./changes.ts";

const ctx = { caller: "cc:1", tool: "test" };
let keep: FakeKeep;
beforeEach(() => {
	keep = useFakeKeep();
});

describe(commit, () => {
	it("sends, confirms and logs a change", async () => {
		const list = addList(keep, "L", ["milk"]);
		const tx = new Tx();
		const milk = must(getModel().itemNodes(list)[0]);
		tx.edit(milk).checked = true;
		await commit(ctx, tx, { summary: "checked milk" });
		expect(keep.notes.get(milk.id)?.checked).toBe(true);
		expect(getChanges().entries().at(-1)).toMatchObject({
			kind: "change",
			summary: "checked milk",
		});
	});

	it("says so when Google keeps other values, and still logs what may have landed", async () => {
		const list = addList(keep, "L", ["milk"]);
		const milk = must(getModel().itemNodes(list)[0]);
		keep.refuse.add(milk.id);
		const tx = new Tx();
		tx.edit(milk).checked = true;
		await expect(commit(ctx, tx, { summary: "checked milk" })).rejects.toThrow(
			/didn't accept/,
		);
		expect(getChanges().entries().at(-1)).toMatchObject({ partial: true });
	});

	it("refuses a change that changed who a note is shared with", async () => {
		const list = addList(keep, "L", []);
		list.roleInfo = [{ email: "owner@example.com", role: "O" }];
		const tx = new Tx();
		tx.edit(list).title = "renamed";
		keep.dropSharing = true; // Google's copy comes back without its sharing
		await expect(commit(ctx, tx, { summary: "renamed" })).rejects.toThrow(
			KeepError,
		);
	});
});
