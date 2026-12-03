/**
 * End-to-end test against a real Keep account, through the built CLI and a running daemon. It only touches
 * notes titled "zz keep-ts …", and trashes them at the end. Run with KEEP_MCP_DIR pointing at a scratch folder.
 *
 *   KEEP_MCP_DIR=/tmp/keep-ts-dev node scripts/live-test.ts
 */
import * as assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import { byItemName } from "../src/match/words.ts";

const LIST = "zz keep-ts list";
const OTHER_LIST = "zz keep-ts other";
const NOTE = "zz keep-ts note";
const PRESET = "zz keep-ts preset";

const CLI = new URL("../dist/cli.mjs", import.meta.url).pathname;
type Json = Record<string, unknown> & { now?: string[] };
/** How a call went: its result or error, and how long it took. */
interface RunResult {
	error?: string;
	ms: number;
	ok?: Json;
}

function run(
	tool: string,
	args: Record<string, unknown>,
	caller = "test:A",
): RunResult {
	const started = Date.now();
	try {
		const out = execFileSync(
			process.execPath,
			[CLI, "call", tool, JSON.stringify(args)],
			{
				encoding: "utf8",
				env: { ...process.env, KEEP_MCP_CALLER: caller },
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		return { ms: Date.now() - started, ok: JSON.parse(out) as Json };
	} catch (e) {
		return {
			error: String((e as { stderr?: string }).stderr ?? e),
			ms: Date.now() - started,
		};
	}
}

let failures = 0;
function step(
	name: string,
	tool: string,
	args: Record<string, unknown>,
	check: (r: RunResult) => void,
	options: { caller?: string } = {},
): Json | undefined {
	const r = run(tool, args, options.caller);
	try {
		check(r);
		console.log(`ok   ${String(r.ms).padStart(5)}ms  ${name}`);
	} catch (e) {
		failures++;
		console.log(
			`FAIL ${String(r.ms).padStart(5)}ms  ${name}\n     ${(e as Error).message.split("\n")[0] ?? ""}\n     got: ${JSON.stringify(r.ok ?? r.error).slice(0, 400)}`,
		);
	}
	return r.ok;
}
const ok = (r: RunResult) => {
	assert.ok(r.ok, r.error ?? "no result");
	return r.ok;
};
const fails = (pattern: RegExp) => (r: RunResult) => {
	assert.ok(r.error, "expected an error");
	assert.match(r.error, pattern);
};

step(
	"create a list",
	"keep_create",
	{
		items: ["Milk", "Bananas", "Eggs (2 dozen)", "Domino dark brown sugar"],
		title: LIST,
	},
	(r) => {
		assert.deepEqual(ok(r).items, [
			"Milk",
			"Bananas",
			"Eggs (2 dozen)",
			"Domino dark brown sugar",
		]);
	},
);
step(
	"refuse a duplicate title",
	"keep_create",
	{ items: ["x"], title: LIST },
	fails(/already exists/),
);
step(
	"create a second list",
	"keep_create",
	{ items: ["flour"], title: OTHER_LIST },
	(r) => void ok(r),
);
step(
	"append at the top, skipping what's there",
	"keep_append",
	{ lines: ["Lettuce", "milk"], position: "top", title: `my ${LIST}` },
	(r) => {
		const j = ok(r);
		assert.deepEqual(j.added, ["Lettuce"]);
		assert.deepEqual(j.already, ["milk"]);
		assert.equal(j.now?.[0], "Lettuce");
	},
);
step(
	"check two, one by a close match",
	"keep_check_item",
	{ items: ["Bananas", "eggs"], title: LIST },
	(r) => {
		assert.deepEqual(ok(r).checked, ["Bananas", "Eggs (2 dozen)"]);
	},
);
step(
	"smart re-add brings back a checked item",
	"keep_append",
	{ lines: ["Banana", "Bread"], title: LIST },
	(r) => {
		const j = ok(r);
		assert.deepEqual(j.re_added, ["Banana"]);
		assert.deepEqual(j.added, ["Bread"]);
	},
);
step("add cheese", "keep_append", { lines: ["Cheese"], title: LIST }, (r) => {
	assert.deepEqual(ok(r).added, ["Cheese"]);
});
step(
	"find an item by part of its text",
	"keep_find_item",
	{ query: "brown sugar", title: LIST },
	(r) => {
		assert.equal(ok(r).on_a_list_now, true);
	},
);
step(
	"move to the top",
	"keep_move_item",
	{ item: "Bread", position: "top", title: LIST },
	(r) => {
		assert.equal(ok(r).now?.[0], "Bread");
	},
);
step(
	"move to position 1",
	"keep_move_item",
	{ item: "Milk", position: 1, title: LIST },
	(r) => {
		assert.equal(ok(r).now?.[1], "Milk");
	},
);
step(
	"edit a checked item's text",
	"keep_edit_item",
	{ item: "eggs", text: "Eggs (3 dozen)", title: LIST },
	(r) => {
		assert.equal(ok(r).text, "Eggs (3 dozen)");
	},
);
step(
	"uncheck it",
	"keep_check_item",
	{ checked: false, item: "Eggs (3 dozen)", title: LIST },
	(r) => {
		assert.deepEqual(ok(r).unchecked, ["Eggs (3 dozen)"]);
	},
);
step(
	"indent under another item",
	"keep_edit_item",
	{ indent_under: "Bread", item: "Domino dark brown sugar", title: LIST },
	(r) => {
		const now = ok(r).now ?? [];
		assert.equal(now[now.indexOf("Bread") + 1], "  Domino dark brown sugar");
	},
);
step(
	"checking a parent checks its sub-items",
	"keep_check_item",
	{ item: "Bread", title: LIST },
	(r) => {
		assert.ok(!(ok(r).now ?? []).includes("  Domino dark brown sugar"));
	},
);
step(
	"smart re-add of the parent brings its sub-items back",
	"keep_append",
	{ lines: ["bread"], position: "top", title: LIST },
	(r) => {
		assert.deepEqual(ok(r).now?.slice(0, 2), [
			"Bread",
			"  Domino dark brown sugar",
		]);
	},
);
step(
	"an amount doesn't make a new item",
	"keep_append",
	{ lines: ["2 gallons of milk"], title: LIST },
	(r) => {
		assert.match(
			String((ok(r).already as string[])[0]),
			/on the list as "Milk"/,
		);
	},
);
step(
	"merge_quantity changes the amount",
	"keep_append",
	{ lines: ["2 gallons of milk"], merge_quantity: true, title: LIST },
	(r) => {
		assert.ok(ok(r).now?.includes("2 gallons of milk"));
	},
);
step(
	"sort alphabetically",
	"keep_reorder",
	{ sort: "alpha", title: LIST },
	(r) => {
		const roots = (ok(r).now ?? []).filter((x) => !x.startsWith("  "));
		assert.deepEqual(roots, [...roots].sort(byItemName)); // "2 gallons of milk" sorts as milk
	},
);
step("check everything", "keep_check_item", { all: true, title: LIST }, (r) => {
	assert.equal(ok(r).left, 0);
});
step(
	"another conversation can't undo it",
	"keep_undo",
	{},
	fails(/hasn't changed Keep/),
	{ caller: "test:B" },
);
step("undo unchecks them again", "keep_undo", {}, (r) => {
	assert.equal((ok(r).undone as unknown[]).length, 1);
});
step("…and the list is back", "keep_read", { title: LIST }, (r) => {
	assert.ok((ok(r).items as string[]).length >= 6);
});
step(
	"delete an item",
	"keep_delete_items",
	{ items: ["Lettuce"], title: LIST },
	(r) => {
		assert.equal(ok(r).deleted, 1);
	},
);
step("undo brings it back", "keep_undo", {}, (r) => void ok(r));
step(
	"…as an item again",
	"keep_find_item",
	{ include_checked: false, query: "lettuce", title: LIST },
	(r) => {
		assert.equal(ok(r).on_a_list_now, true);
	},
);
step(
	"move to another list",
	"keep_move_item",
	{ item: "Lettuce", position: "top", title: LIST, to_list: OTHER_LIST },
	(r) => {
		assert.equal(ok(r).now?.[0], "Lettuce");
	},
);
step("undo the move", "keep_undo", {}, (r) => void ok(r));
step("…back where it was", "keep_read", { title: OTHER_LIST }, (r) => {
	assert.deepEqual(ok(r).items, ["flour"]);
});
step(
	"a dry run with nothing checked",
	"keep_clear_checked",
	{ dry_run: true, title: LIST },
	(r) => {
		assert.equal(ok(r).count, 0);
	},
);
step(
	"check two",
	"keep_check_item",
	{ items: ["Bananas", "Cheese"], title: LIST },
	(r) => void ok(r),
);
step(
	"a dry run previews them",
	"keep_clear_checked",
	{ dry_run: true, title: LIST },
	(r) => {
		assert.equal(ok(r).count, 2);
	},
);
step(
	"save a preset",
	"keep_preset",
	{ action: "set", name: PRESET, title: LIST },
	(r) => void ok(r),
);
step("a preset as a name", "keep_read", { title: PRESET }, (r) => {
	assert.equal(ok(r).preset, PRESET);
});
step(
	"delete the preset",
	"keep_preset",
	{ action: "delete", name: PRESET },
	(r) => void ok(r),
);
step(
	"'my list' asks which",
	"keep_read",
	{ title: "my list" },
	fails(/Which list/),
);
step(
	"'grocery list' finds Shopping",
	"keep_read",
	{ title: "grocery list" },
	(r) => {
		assert.equal(ok(r).title, "Shopping");
	},
);
step(
	"a remote connector can't share",
	"keep_share",
	{ add: ["a@example.com"], title: LIST },
	fails(/remote connector/),
	{ caller: "bridge" },
);

step("usuals", "keep_usuals", { limit: 3 }, (r) => {
	assert.equal((ok(r).usuals as unknown[]).length, 3);
});

step(
	"lenient arguments",
	"keep_append",
	{ items: "Cheese", list: LIST },
	(r) => {
		assert.deepEqual(ok(r).re_added, ["Cheese"]);
	},
);
const madeNote = step(
	"create a bulleted note",
	"keep_create",
	{
		body: "Porch\n• motion sensor\n• lights\n\nEntry\n• shelving",
		title: NOTE,
	},
	(r) => void ok(r),
);
step(
	"add under a heading in the note's bullet style",
	"keep_append",
	{ lines: ["doorbell"], title: NOTE, under: "porch" },
	(r) => {
		assert.deepEqual(ok(r).added, ["doorbell"]);
	},
);
step(
	"skip a line that's there",
	"keep_append",
	{ lines: ["Lights", "mat"], title: NOTE },
	(r) => {
		assert.deepEqual(ok(r).already, ["Lights"]);
	},
);
step(
	"check off a note line",
	"keep_check_item",
	{ item: "motion sensor", title: NOTE },
	(r) => {
		assert.deepEqual(ok(r).checked, ["motion sensor"]);
	},
);
step(
	"re-adding it reopens it",
	"keep_append",
	{ lines: ["motion sensor"], title: NOTE },
	(r) => {
		assert.deepEqual(ok(r).re_added, ["motion sensor"]);
	},
);
step(
	"delete a note line",
	"keep_delete_items",
	{ items: ["shelving"], title: NOTE },
	(r) => {
		assert.deepEqual(ok(r).lines, ["shelving"]);
	},
);
step("the note reads as expected", "keep_read", { title: NOTE }, (r) => {
	assert.equal(
		ok(r).text,
		"Porch\n• motion sensor\n• lights\n• doorbell\n\nEntry\n• mat",
	);
});
step(
	"label a note",
	"keep_update_note",
	{ add_labels: ["zz-ts-label"], title: NOTE },
	(r) => {
		assert.deepEqual(ok(r).labels, ["zz-ts-label"]);
	},
);
const preview = step(
	"deleting a label in use asks first",
	"keep_labels",
	{ action: "delete", name: "zz-ts-label" },
	(r) => {
		assert.ok(ok(r).confirm_token);
	},
);
step(
	"…and goes with the token",
	"keep_labels",
	{ action: "delete", confirm: preview?.confirm_token, name: "zz-ts-label" },
	(r) => {
		assert.equal(ok(r).deleted_label, "zz-ts-label");
	},
);

step(
	"restoring a note that isn't in the trash says so",
	"keep_update_note",
	{ title: String(madeNote?.id), trashed: false }, // by id: earlier runs left trashed notes by this name
	(r) => {
		assert.match(String(ok(r).hint), /isn't in the trash/);
	},
);

for (const t of [LIST, OTHER_LIST, NOTE]) {
	step(`trash ${t}`, "keep_update_note", { title: t, trashed: true }, (r) => {
		assert.equal(ok(r).trashed, true);
	});
}
console.log(failures ? `\n${String(failures)} failed` : "\nall passed");
process.exitCode = failures ? 1 : 0;
