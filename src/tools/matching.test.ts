import { beforeEach, describe, expect, it } from "vitest";

import { getModel } from "../state.ts";
import {
	addList,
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

describe("non-Latin and emoji items", () => {
	it("matches them by their own text, never by an empty key", async () => {
		const list = addList(keep, "Покупки", ["молоко", "хлеб", "🍎"]);
		await call("keep_delete_items", { items: ["хлеб"], title: "покупки" });
		expect(rowsOf(list)).toEqual(["молоко", "🍎"]);
		expect(
			await call("keep_append", { lines: ["сыр"], title: "Покупки" }),
		).toMatchObject({ added: ["сыр"] });
		await expect(
			call("keep_check_item", { item: "🍌", title: "Покупки" }),
		).rejects.toThrow(/No unchecked item|No item/);
		expect(rowsOf(list).filter((r) => r.startsWith("[x]"))).toEqual([]);
	});
});

describe("emoji in items", () => {
	it("matches plain text to an emoji-tagged item, and tells emoji twins apart", async () => {
		const list = addList(keep, "Shopping", [
			"🥛 Milk",
			"Eggs 🥚",
			"[x] 🍞 Bread",
			"🎂 Mom",
			"🎁 Mom",
		]);
		expect(
			await call("keep_append", {
				lines: ["milk", "eggs", "bread"],
				title: "Shopping",
			}),
		).toMatchObject({ already: ["milk", "eggs"], re_added: ["bread"] });
		await call("keep_check_item", { item: "🎁 Mom", title: "Shopping" });
		expect(rowsOf(list)).toContain("[x] 🎁 Mom");
		expect(rowsOf(list)).toContain("🎂 Mom");
		await expect(
			call("keep_check_item", {
				checked: false,
				item: "mom",
				title: "Shopping",
			}),
		).resolves.toMatchObject({ unchecked: ["🎁 Mom"] });
	});

	it("prefers the exact item over a longer one", async () => {
		const list = addList(keep, "Shopping", ["🥛 Milk", "Milk chocolate"]);
		await call("keep_check_item", { item: "milk", title: "Shopping" });
		expect(rowsOf(list)).toEqual(["[x] 🥛 Milk", "Milk chocolate"]);
	});
});

describe("checking what's already checked", () => {
	it("never checks a similar item instead", async () => {
		const list = addList(keep, "Shopping", ["Milk chocolate", "[x] Milk"]);
		expect(
			await call("keep_check_item", { item: "milk", title: "Shopping" }),
		).toMatchObject({ already: ["Milk"], checked: [] });
		expect(rowsOf(list)).toEqual(["Milk chocolate", "[x] Milk"]);
	});

	it("picks the exact text out of emoji twins, either way", async () => {
		const list = addList(keep, "Family", ["Mom", "🎂 Mom"]);
		await call("keep_check_item", { item: "🎂 Mom", title: "Family" });
		await call("keep_check_item", { item: "Mom", title: "Family" });
		expect(rowsOf(list)).toEqual(["[x] Mom", "[x] 🎂 Mom"]);
	});
});

describe("an old checked item next to the one on the list", () => {
	it("leaves the checked one alone when checking, editing or deleting", async () => {
		const list = addList(keep, "Shopping", [
			"2 gallons of milk",
			"Eggs (1 dozen)",
			"[x] Milk",
			"[x] Eggs",
		]);
		await call("keep_check_item", { item: "milk", title: "Shopping" });
		await call("keep_edit_item", {
			item: "eggs",
			text: "Eggs (2 dozen)",
			title: "Shopping",
		});
		expect(rowsOf(list)).toEqual([
			"[x] 2 gallons of milk",
			"Eggs (2 dozen)",
			"[x] Milk",
			"[x] Eggs",
		]);
		await call("keep_delete_items", { items: ["eggs"], title: "Shopping" });
		expect(rowsOf(list)).toEqual([
			"[x] 2 gallons of milk",
			"[x] Milk",
			"[x] Eggs",
		]);
	});

	it("checks the open line in a note, not the one already done", async () => {
		const note = addNote(keep, "Errands", "• 2 gallons of milk\n✓ Milk");
		await call("keep_check_item", { item: "milk", title: "Errands" });
		expect(getModel().noteText(note)).toBe("✓ 2 gallons of milk\n✓ Milk");
	});
});

describe("round-8 cases", () => {
	it("spares only items still to check, not an old checked one", async () => {
		const list = addList(keep, "Shopping", [
			"Dark chocolate",
			"Bread",
			"[x] Chocolate",
		]);
		await call("keep_check_item", {
			all_except: ["chocolate"],
			title: "Shopping",
		});
		expect(rowsOf(list)).toEqual([
			"Dark chocolate",
			"[x] Bread",
			"[x] Chocolate",
		]);
	});

	it("knows an open note line is already there, before reopening a done one", async () => {
		const note = addNote(
			keep,
			"Errands",
			"✓ Milk\n• Bread\n• 2 gallons of milk",
		);
		expect(
			await call("keep_append", { lines: ["milk"], title: "Errands" }),
		).toMatchObject({ already: ["milk"] });
		expect(getModel().noteText(note)).toBe(
			"✓ Milk\n• Bread\n• 2 gallons of milk",
		);
	});

	it("doesn't read 2% as an amount", async () => {
		const list = addList(keep, "Shopping", ["Milk", "[x] 2% milk"]);
		expect(
			await call("keep_append", { lines: ["2% milk"], title: "Shopping" }),
		).toMatchObject({ re_added: ["2% milk"] });
		await call("keep_delete_items", { items: ["2% milk"], title: "Shopping" });
		expect(rowsOf(list)).toEqual(["Milk"]);
	});

	it("checks the lines it finds in a note, and lists the ones it doesn't", async () => {
		const note = addNote(keep, "Packing", "• Socks\n• Shirts");
		expect(
			await call("keep_check_item", {
				items: ["socks", "unicorn"],
				title: "Packing",
			}),
		).toMatchObject({ checked: ["Socks"], not_found: [expect.any(String)] });
		expect(getModel().noteText(note)).toBe("✓ Socks\n• Shirts");
	});
});

describe("round-9 cases", () => {
	it("stops all_except when a name to leave matches nothing", async () => {
		const list = addList(keep, "Shopping", ["Sourdough loaf", "Milk", "Eggs"]);
		await expect(
			call("keep_check_item", { all_except: ["bread"], title: "Shopping" }),
		).rejects.toThrow(/Nothing changed/);
		expect(rowsOf(list)).toEqual(["Sourdough loaf", "Milk", "Eggs"]);
	});

	it("keeps amounts when appending to a note", async () => {
		const note = addNote(keep, "Errands", "• Milk\n✓ Eggs");
		expect(
			await call("keep_append", {
				lines: ["2 gallons of milk", "2 dozen eggs"],
				title: "Errands",
			}),
		).toMatchObject({
			already: ['2 gallons of milk (in the note as "Milk")'],
			hint: expect.stringContaining("merge_quantity"),
			re_added: ["Eggs -> 2 dozen eggs"],
		});
		expect(getModel().noteText(note)).toBe("• Milk\n• 2 dozen eggs");
	});

	it("tells extra firm tofu from firm tofu, and percentages from amounts", async () => {
		const list = addList(keep, "Shopping", ["Firm tofu", "1.5% milk"]);
		expect(
			await call("keep_append", {
				lines: ["extra firm tofu", "3.5% milk"],
				title: "Shopping",
			}),
		).toMatchObject({ added: ["extra firm tofu", "3.5% milk"] });
		expect(rowsOf(list)).toHaveLength(4);
	});
});

describe("round-10 cases", () => {
	it("keeps a mostly checked-off note's bullets when adding", async () => {
		const note = addNote(keep, "Costco", "• Bread\n✓ Milk\n✓ Eggs\n✓ Butter");
		await call("keep_append", { lines: ["cheese", "milk"], title: "Costco" });
		expect(getModel().noteText(note)).toBe(
			"• Bread\n• Milk\n✓ Eggs\n✓ Butter\n• cheese",
		);
	});

	it("calls only an exact match already checked, not a close one", async () => {
		addList(keep, "Shopping", ["Bread", "[x] String cheese"]);
		await expect(
			call("keep_check_item", { item: "cheese", title: "Shopping" }),
		).rejects.toThrow(/No unchecked item/);
	});

	it("knows hyphenated amounts", async () => {
		addList(keep, "Shopping", ["La Croix", "Avocados"]);
		expect(
			await call("keep_append", {
				lines: ["12-pack of La Croix", "2-3 avocados"],
				title: "Shopping",
			}),
		).toMatchObject({
			already: [
				'12-pack of La Croix (on the list as "La Croix")',
				'2-3 avocados (on the list as "Avocados")',
			],
		});
	});

	it("points notes at merge_quantity alone", async () => {
		addNote(keep, "Errands", "• Milk");
		expect(
			await call("keep_append", {
				lines: ["2 gallons of milk"],
				title: "Errands",
			}),
		).toMatchObject({
			hint: "To change an amount, pass merge_quantity: true.",
		});
	});

	it("keeps what a checked-off item said when the new line says no more", async () => {
		const list = addList(keep, "Shopping", ["[x] 2 gallons of milk"]);
		await call("keep_append", { lines: ["milk"], title: "Shopping" });
		expect(rowsOf(list)).toEqual(["2 gallons of milk"]);
	});
});

describe("round-11 cases", () => {
	it("knows recipe amounts", async () => {
		addList(keep, "Shopping", [
			"Flour",
			"Olive oil",
			"Salt",
			"Butter",
			"Sugar",
		]);
		const result = await call("keep_append", {
			lines: [
				"2 cups flour",
				"1 tbsp olive oil",
				"1 tsp salt",
				"1/2 cup butter",
				"1 cup of sugar",
			],
			title: "Shopping",
		});
		expect(result.added).toBeUndefined();
		expect(result.already).toHaveLength(5);
	});

	it("keeps amounts when a plain name is added, even with merge_quantity", async () => {
		const list = addList(keep, "Shopping", [
			"2 gallons of milk",
			"Eggs (2 dozen)",
		]);
		const result = await call("keep_append", {
			lines: ["milk", "eggs", "bread"],
			merge_quantity: true,
			title: "Shopping",
		});
		expect(result).toMatchObject({
			added: ["bread"],
			already: ["milk", "eggs"],
		});
		expect(rowsOf(list)).toEqual([
			"2 gallons of milk",
			"Eggs (2 dozen)",
			"bread",
		]);
	});

	it("says an item checked by id is already checked", async () => {
		const list = addList(keep, "Shopping", ["[x] Milk"]);
		const [milk] = getModel().itemNodes(list);
		expect(
			await call("keep_check_item", { item: must(milk).id, title: "Shopping" }),
		).toMatchObject({ already: ["Milk"] });
	});
});

describe("round-12 cases", () => {
	it("knows fractions and amounts written against the unit", async () => {
		addList(keep, "Shopping", [
			"Butter",
			"Ground beef",
			"Spinach",
			"[x] Sugar",
			"[x] Milk",
		]);
		const result = await call("keep_append", {
			lines: [
				"½ cup butter",
				"2lb ground beef",
				"500g spinach",
				"¾ cup sugar",
				"1L milk",
			],
			title: "Shopping",
		});
		expect(result.added).toBeUndefined();
		expect(result.re_added).toHaveLength(2);
	});

	it("adds under a bulleted line among its own sub-lines", async () => {
		const note = addNote(
			keep,
			"Today",
			"Today\n• laundry\n• groceries\n  • milk\n  • eggs\n• call Sam",
		);
		await call("keep_append", {
			lines: ["bread"],
			title: "Today",
			under: "groceries",
		});
		expect(getModel().noteText(note)).toBe(
			"Today\n• laundry\n• groceries\n  • milk\n  • eggs\n  • bread\n• call Sam",
		);
	});
});

describe("round-13 cases", () => {
	it("knows sizes after an amount, the fraction slash, and fractions against the unit", async () => {
		addList(keep, "Shopping", [
			"Eggs",
			"Onions",
			"Carrots",
			"Butter",
			"[x] Garlic",
		]);
		const result = await call("keep_append", {
			lines: [
				"3 large eggs",
				"1 large onion",
				"2 medium carrots",
				"1⁄2 cup butter",
				"4 large cloves garlic",
				"½lb butter",
			],
			title: "Shopping",
		});
		expect(result.added).toBeUndefined();
		expect(result.re_added).toEqual(["Garlic -> 4 large cloves garlic"]);
	});

	it("keeps a size that's part of the name", async () => {
		addList(keep, "Shopping", ["Trash bags"]);
		expect(
			await call("keep_append", {
				lines: ["Large trash bags"],
				title: "Shopping",
			}),
		).toMatchObject({ added: ["Large trash bags"] });
	});
});

describe("round-14 cases", () => {
	it("matches items named by their size, and sizes after a unit", async () => {
		addList(keep, "Shopping", ["Large eggs", "Shrimp", "Small plates"]);
		const result = await call("keep_append", {
			lines: ["2 large eggs", "2 lbs large shrimp", "2 small plates"],
			title: "Shopping",
		});
		expect(result.added).toBeUndefined();
		expect(result.already).toHaveLength(3);
	});

	it("reads amounts at the end the same way as at the start", async () => {
		addList(keep, "Shopping", ["Flour", "Milk", "Eggs"]);
		const result = await call("keep_append", {
			lines: ["Flour 1/2 cup", "Milk ½ gallon", "Eggs 2-3 lb"],
			title: "Shopping",
		});
		expect(result.added).toBeUndefined();
	});
});

describe("round-15 cases", () => {
	it("keeps different sizes and dimensions apart", async () => {
		addList(keep, "Shopping", [
			"1 large bag of ice",
			"2 x 4 studs",
			"iPhone 15 case",
		]);
		const result = await call("keep_append", {
			lines: ["1 small bag of ice", "2 x 6 studs", "iPhone 16 case"],
			title: "Shopping",
		});
		expect(result.added).toEqual([
			"1 small bag of ice",
			"2 x 6 studs",
			"iPhone 16 case",
		]);
	});

	it("leaves out of usuals what's on the list under another amount or size", async () => {
		addList(keep, "Shopping", [
			"2 large eggs",
			"[x] Large eggs",
			"[x] Large eggs",
			"[x] Bread",
			"[x] Bread",
		]);
		expect(await call("keep_usuals", { title: "Shopping" })).toMatchObject({
			not_listed_because_already_on: ["Large eggs"],
			usuals: [{ item: "Bread", times: 2 }],
		});
	});
});

describe("round-16 cases", () => {
	it("reads counts of packs and cases as amounts", async () => {
		addList(keep, "Shopping", ["Seltzer", "Rice", "Water"]);
		const result = await call("keep_append", {
			lines: [
				"2x 12-pack of seltzer",
				"2 x 2 lb bags of rice",
				"Water 2 cases",
			],
			title: "Shopping",
		});
		expect(result.added).toBeUndefined();
		expect(result.already).toHaveLength(3);
	});
});

describe("round-17 cases", () => {
	it("counts an item's repeats across amounts and emoji", async () => {
		addList(keep, "Shopping", [
			"[x] Milk",
			"[x] 🥛 Milk",
			"[x] 3 large eggs",
			"[x] Eggs",
		]);
		const { usuals } = await call("keep_usuals", { title: "Shopping" });
		expect(usuals).toEqual([
			{ item: "Milk", times: 2 },
			{ item: "3 large eggs", times: 2 },
		]);
	});
});

describe("round-18 cases", () => {
	it("counts sized and unsized repeats together, and knows any of them on the list", async () => {
		addList(keep, "Shopping", [
			"2 small eggs",
			"[x] 2 large eggs",
			"[x] 2 small eggs",
			"[x] 2 small eggs",
			"[x] Large trash bags",
			"[x] 2 large trash bags",
		]);
		expect(await call("keep_usuals", { title: "Shopping" })).toMatchObject({
			not_listed_because_already_on: ["2 small eggs"],
			usuals: [{ item: "Large trash bags", times: 2 }],
		});
	});
});

describe("round-19 cases", () => {
	it("shows a group of repeats by the item bought most, counted alone", async () => {
		addList(keep, "Shopping", [
			"[x] Large trash bags",
			"[x] Small trash bags",
			"[x] Small trash bags",
			"[x] Small trash bags",
		]);
		const { usuals } = await call("keep_usuals", { title: "Shopping" });
		expect(usuals).toEqual([{ item: "Small trash bags", times: 3 }]);
	});
});

describe("round-20 cases", () => {
	it("counts an item's repeats in any amount when picking the usual", async () => {
		addList(keep, "Shopping", [
			"[x] 2 small trash bags",
			"[x] 3 small trash bags",
			"[x] Small trash bags x2",
			"[x] Large trash bags",
			"[x] Large trash bags",
		]);
		const { usuals } = await call("keep_usuals", { title: "Shopping" });
		expect(usuals).toEqual([
			{ item: expect.stringMatching(/small/i), times: 3 },
		]);
	});
});
