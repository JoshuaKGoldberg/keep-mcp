#!/usr/bin/env node
/**
 * Google Keep for Claude, fast, through Keep's own sync API inside a signed-in Chrome.
 *
 *   keep-mcp                       stdio MCP server (a thin front; the work happens in one shared daemon)
 *   keep-mcp --daemon              the daemon (started on demand, shared by every session and any remote connector)
 *   keep-mcp call TOOL [JSON]      call a tool:  keep-mcp call keep_read '{"title": "shopping"}'
 *   keep-mcp tools                 list the tools
 *   keep-mcp list | read TITLE | search TEXT | append TITLE ITEM... | check TITLE ITEM | status
 */
import { errorText, KeepError } from "./core/errors.ts";
import { quote } from "./core/util.ts";
import { callTool, listTools } from "./server/client.ts";
import { serve } from "./server/front.ts";

async function cli([command = "", ...rest]: string[]): Promise<void> {
	if (command === "tools") {
		for (const tool of (await listTools()).tools) {
			console.log(`${tool.name}: ${tool.description}`);
		}
		return;
	}
	const shortcuts: Record<string, () => [string, Record<string, unknown>]> = {
		append: () => ["keep_append", { lines: rest.slice(1), title: rest[0] }],
		call: () => [
			rest[0] ?? "",
			rest[1] ? (JSON.parse(rest[1]) as Record<string, unknown>) : {},
		],
		check: () => ["keep_check_item", { item: rest[1], title: rest[0] }],
		list: () => ["keep_list", {}],
		read: () => ["keep_read", { title: rest[0] }],
		search: () => ["keep_search", { text: rest[0] }],
		status: () => ["keep_status", {}],
	};
	const make = Object.hasOwn(shortcuts, command)
		? shortcuts[command]
		: undefined;
	if (!make) {
		throw new KeepError(
			`Unknown command ${quote(command)}: use tools, ${Object.keys(shortcuts).join(", ")}.`,
		);
	}
	const [name, args] = make();
	// KEEP_MCP_CALLER lets tests act as a particular conversation (or as a remote connector, "bridge")
	console.log(
		JSON.stringify(
			await callTool(name, args, process.env.KEEP_MCP_CALLER ?? "cli"),
			null,
			1,
		),
	);
}

const args = process.argv.slice(2);
try {
	if (args[0] === "--daemon") {
		// only the daemon loads the tools, the model and the browser
		const { daemon } = await import("./server/daemon.ts");
		await daemon();
	} else if (args.length) {
		await cli(args);
	} else {
		await serve();
	}
} catch (error) {
	console.error(`error: ${errorText(error)}`);
	process.exitCode = 1;
}
