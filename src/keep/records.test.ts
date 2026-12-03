import { describe, expect, it } from "vitest";

import { EPOCH } from "../core/util.ts";
import { type KeepNode, liveLabelIds, trashed } from "./nodes.ts";
import { field, recordFor, setField } from "./records.ts";

const node = (extra: Partial<KeepNode> = {}): KeepNode => ({
	id: "n",
	parentId: "root",
	type: "NOTE",
	...extra,
});

describe(field, () => {
	it("reads fields the way Keep means them", () => {
		const n = node({ text: "" });
		expect(field(n, "text")).toBeNull();
		expect(field(n, "checked")).toBe(false);
		expect(field(n, "color")).toBe("DEFAULT");
		expect(field(n, "trashed")).toBe(false);
		expect(field(node({ sortValue: "42" }), "sortValue")).toBe(42);
	});
});

describe(setField, () => {
	it("puts labels back, keeping the refs Keep knows", () => {
		const n = node({
			labelIds: [
				{ deleted: EPOCH, labelId: "a" },
				{ deleted: EPOCH, labelId: "b" },
			],
		});
		setField(n, "labelIds", ["b", "c"]);
		expect(liveLabelIds(n).sort()).toEqual(["b", "c"]);
		expect(n.labelIds?.map((l) => l.labelId)).toEqual(["a", "b", "c"]);
	});

	it("trashes and restores", () => {
		const n = node();
		setField(n, "trashed", true);
		expect(trashed(n)).toBe(true);
		setField(n, "trashed", false);
		expect(trashed(n)).toBe(false);
	});
});

describe(recordFor, () => {
	it("records only the fields a change touched, and skips a node that was only touched", () => {
		const before = {
			checked: false,
			id: "i",
			sortValue: "10",
			text: "Milk",
			type: "LIST_ITEM" as const,
		};
		expect(
			recordFor(before, {
				...before,
				checked: true,
				timestamps: { updated: "now" },
			}),
		).toEqual({
			after: { checked: true },
			fields: { checked: false },
			id: "i",
		});
		expect(
			recordFor(before, { ...before, timestamps: { updated: "now" } }),
		).toBeUndefined();
	});

	it("keeps a deleted node, and what a made node was made with", () => {
		const before = { id: "i", text: "x", type: "LIST_ITEM" as const };
		expect(
			recordFor(before, {
				...before,
				timestamps: { deleted: "2026-12-02T00:00:00.000Z" },
			}),
		).toEqual({ deleted: true, id: "i", snap: before });
		expect(recordFor(undefined, before)).toMatchObject({
			absent: true,
			created: { text: "x" },
			id: "i",
		});
	});
});
