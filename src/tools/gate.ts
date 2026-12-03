/** The confirm step for changes that are big, shared or can't be undone: a preview, then a one-time token. */
import * as crypto from "node:crypto";

import type { CallContext } from "../core/context.ts";

import { byCodePoint, duration, MINUTE_MS } from "../core/util.ts";
import { boolean, string } from "./define.ts";

/** The argument that carries a confirm_token back. */
export const CONFIRM_ARG = string(
	"Only on a second call: the confirm_token the first call returned, after the user agreed.",
);
/** The argument that asks for the preview only. */
export const DRY_RUN_ARG = boolean("Only show what would happen.");

/** Deleting more than this many items at once needs a confirm_token. */
export const BULK_DELETE = 10;
/** Checking or unchecking more than this many at once needs one too. */
export const BULK_CHECK = 25;

const TTL_MS = 10 * MINUTE_MS;
const TOKEN_BYTES = 4;
const tokens = new Map<string, { expires: number; fingerprint: string }>();

/** What a call would do, shown to the user before they confirm it. */
export type Preview = Record<string, unknown>;

/**
 * Makes the look-first step impossible to skip. The first call gets a preview and a confirm_token; a second call
 * from the same conversation with the same arguments and that token goes through, once, within TTL_MS, and only
 * if it would still affect exactly the same things (`targets`, such as item ids): anything checked or trashed since
 * the preview needs a new one. A dry run always gets the preview (its token works for the same call without
 * dry_run). With `over`, a call affecting that many things or fewer goes ahead without asking (unless it's a dry
 * run), and a call that would affect nothing gets its preview without a token. Returns undefined when the call may
 * go ahead, else the preview to return instead.
 */
export function gate(
	ctx: CallContext,
	args: Record<string, unknown>,
	targets: string[],
	preview: Preview,
	options: { over?: number } = {},
): Preview | undefined {
	if (
		options.over !== undefined &&
		targets.length <= options.over &&
		args.dry_run !== true
	) {
		return undefined; // few enough to go ahead without asking
	}
	if (!targets.length) {
		return preview; // nothing it would affect: the preview, with nothing to confirm
	}
	const settings = Object.entries(args)
		.filter(([k]) => k !== "confirm" && k !== "dry_run")
		.sort(([a], [b]) => byCodePoint(a, b));
	const fingerprint = crypto
		.createHash("sha256")
		.update(
			JSON.stringify([
				ctx.caller,
				ctx.tool,
				settings,
				[...targets].sort(byCodePoint),
			]),
		)
		.digest("hex");
	const now = Date.now();
	for (const [token, held] of tokens) {
		if (held.expires < now) {
			tokens.delete(token);
		}
	}
	const given = args.confirm;
	if (
		args.dry_run !== true &&
		typeof given === "string" &&
		tokens.get(given)?.fingerprint === fingerprint
	) {
		tokens.delete(given);
		return undefined;
	}
	const token = crypto.randomBytes(TOKEN_BYTES).toString("hex");
	tokens.set(token, { expires: now + TTL_MS, fingerprint });
	return {
		...preview,
		confirm_token: token,
		needs_confirm: true,
		next: `Check with the user. If they agree, call again with the same arguments plus confirm: "${token}" (valid for ${duration(TTL_MS)}).`,
	};
}
