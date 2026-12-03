import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

import { KeepError } from "../core/errors.ts";
import { PresetStore } from "./presetStore.ts";

const fileIn = () =>
	path.join(fs.mkdtempSync(path.join(os.tmpdir(), "keep-presets-")), "p.json");

describe(PresetStore, () => {
	it("stores by name, case aside, and picks up edits made by hand", () => {
		const file = fileIn();
		const store = new PresetStore(file);
		store.set(" Groceries ", { title: "Shopping" });
		expect(store.get("groceries")).toEqual({ title: "Shopping" });
		fs.writeFileSync(file, JSON.stringify({ Dairy: { title: "Shopping" } }));
		fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
		expect([...store.all().keys()]).toEqual(["dairy"]);
		expect(store.delete("DAIRY")).toBe(true);
		expect(store.all().size).toBe(0);
	});

	it("never writes over a file that doesn't read as presets", () => {
		const file = fileIn();
		fs.writeFileSync(file, "{ oops");
		const store = new PresetStore(file);
		expect(() => {
			store.set("x", { title: "X" });
		}).toThrow(KeepError);
		expect(fs.readFileSync(file, "utf8")).toBe("{ oops");
		fs.writeFileSync(file, "null");
		fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
		expect(() => store.get("x")).toThrow(/should hold an object/);
	});
});
