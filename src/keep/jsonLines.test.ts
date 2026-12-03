import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

import { JsonLinesLog } from "./jsonLines.ts";

describe(JsonLinesLog, () => {
	it("appends, reads back, and cuts back to its newest lines past its size", () => {
		const file = path.join(
			fs.mkdtempSync(path.join(os.tmpdir(), "keep-log-")),
			"log.jsonl",
		);
		const log = new JsonLinesLog<{ n: number }>(file, { bytes: 50, lines: 3 });
		log.append([{ n: 1 }, { n: 2 }]);
		expect(new JsonLinesLog(file, { bytes: 50, lines: 3 }).entries()).toEqual([
			{ n: 1 },
			{ n: 2 },
		]);
		log.append(Array.from({ length: 10 }, (_, x) => ({ n: x + 3 })));
		expect(log.entries()).toEqual([{ n: 10 }, { n: 11 }, { n: 12 }]);
		expect(new JsonLinesLog(file, { bytes: 50, lines: 3 }).entries()).toEqual(
			log.entries(),
		);
	});
});
