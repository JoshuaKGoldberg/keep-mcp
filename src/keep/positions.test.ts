import { beforeEach, describe, expect, it } from "vitest";

import { asInt } from "../core/util.ts";
import { getModel } from "../state.ts";
import {
	addList,
	type FakeKeep,
	must,
	useFakeKeep,
} from "../testing/fakeKeep.ts";
import { Tx } from "./changes.ts";
import {
	longestIncreasing,
	place,
	regroup,
	reorderMinimal,
	sortBelowFamily,
} from "./positions.ts";

let keep: FakeKeep;
beforeEach(() => {
	keep = useFakeKeep();
});

describe(longestIncreasing, () => {
	it("finds the indexes of a longest increasing run", () => {
		expect(longestIncreasing([0, 1, 2])).toEqual([0, 1, 2]);
		expect(longestIncreasing([2, 0, 1])).toEqual([1, 2]);
		expect(longestIncreasing([])).toEqual([]);
	});
});

describe(place, () => {
	it("puts an item between neighbours, renumbering when they touch", () => {
		const list = addList(keep, "L", ["a", "b"]);
		const items = getModel().itemNodes(list);
		const a = must(items[0]);
		const b = must(items[1]);
		b.sortValue = asInt(a.sortValue) - 1; // no room between a and b
		const tx = new Tx();
		const sort = place(tx, list, 1);
		expect(sort).toBeLessThan(asInt(tx.view(a).sortValue));
		expect(sort).toBeGreaterThan(asInt(tx.view(b).sortValue));
	});
});

describe(reorderMinimal, () => {
	it("moves only the items out of place", () => {
		const list = addList(keep, "L", ["b", "c", "d", "a"]);
		const items = getModel().itemNodes(list);
		const target = [...items].sort((x, y) =>
			(x.text ?? "").localeCompare(y.text ?? ""),
		);
		const tx = new Tx();
		expect(reorderMinimal(tx, items, items, target)).toBe(true);
		expect([...tx.changed.values()].map((n) => n.text)).toEqual(["a"]);
		const order = target.map((i) => asInt(tx.view(i).sortValue));
		expect(order).toEqual([...order].sort((x, y) => y - x));
	});
});

describe(regroup, () => {
	it("puts sub-items between their item and the next", () => {
		const list = addList(keep, "L", ["a", "  a1", "b"]);
		const items = getModel().itemNodes(list);
		const a = must(items[0]);
		const a1 = must(items[1]);
		const b = must(items[2]);
		a1.sortValue = 5_000_000; // misplaced, above everything
		const tx = new Tx();
		regroup(tx, list);
		const moved = asInt(tx.view(a1).sortValue);
		expect(moved).toBeLessThan(asInt(a.sortValue));
		expect(moved).toBeGreaterThan(asInt(b.sortValue));
	});
});

describe(sortBelowFamily, () => {
	it("lands just below the old family even when sortValues tie", () => {
		const list = addList(keep, "L", ["a", "  a1", "  a2", "b"]);
		const nodes = getModel().itemNodes(list);
		for (const n of nodes) {
			n.sortValue = 100; // every value the same
		}
		const a = must(nodes[0]);
		const a2 = must(nodes[2]);
		const tx = new Tx();
		const sort = sortBelowFamily(tx, list, a, new Set([a2.id]));
		const b = nodes.find((n) => n.text === "b");
		expect(sort).toBeLessThan(asInt(tx.view(a).sortValue));
		expect(sort).toBeGreaterThan(asInt(b ? tx.view(b).sortValue : 0));
	});
});
