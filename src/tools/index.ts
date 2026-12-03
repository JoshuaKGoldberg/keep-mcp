/** Every tool, and the list MCP clients see. */
import { keepAppend } from "./append.ts";
import { keepEditItem, keepMoveItem, keepReorder } from "./arrange.ts";
import { keepCheckItem } from "./check.ts";
import { inputSchema, type ToolSpec } from "./define.ts";
import { keepClearChecked, keepDeleteItems } from "./deleteItems.ts";
import { keepHistory, keepPreset, keepStatus, keepUndo } from "./meta.ts";
import {
	keepConvert,
	keepCreate,
	keepEmptyTrash,
	keepLabels,
	keepShare,
	keepUpdateNote,
} from "./notes.ts";
import {
	keepActivity,
	keepFindItem,
	keepList,
	keepRead,
	keepSearch,
	keepUsuals,
} from "./reading.ts";

/** Every tool, in the order clients list them. */
const TOOLS: ToolSpec[] = [
	keepList,
	keepRead,
	keepSearch,
	keepCreate,
	keepAppend,
	keepCheckItem,
	keepFindItem,
	keepMoveItem,
	keepReorder,
	keepEditItem,
	keepDeleteItems,
	keepClearChecked,
	keepUpdateNote,
	keepConvert,
	keepLabels,
	keepShare,
	keepActivity,
	keepUsuals,
	keepHistory,
	keepUndo,
	keepPreset,
	keepStatus,
	keepEmptyTrash,
];

export const BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

/** The tool list as MCP's tools/list gives it. */
export function toolList(): Record<string, unknown>[] {
	return TOOLS.map((tool) => ({
		annotations: {
			destructiveHint: Boolean(tool.destructive),
			idempotentHint: !tool.write,
			openWorldHint: Boolean(tool.openWorld),
			readOnlyHint: !tool.write,
		},
		description: tool.description,
		inputSchema: inputSchema(tool),
		name: tool.name,
	}));
}
