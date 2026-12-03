/** Presets as note names: the rule that decides when a name means a preset. */
import type { Preset } from "../keep/presetStore.ts";

import { errorText, KeepError } from "../core/errors.ts";
import { log } from "../core/util.ts";
import { POSSESSIVE, sameTitle } from "../match/words.ts";
import { getModel, getPresets } from "../state.ts";

/**
 * The preset a name means: one by that name (without "my", or a trailing "list"), unless a note is titled exactly
 * that, which wins. Reading and changing a note go by this same rule. A broken presets file counts as no presets
 * here, so it never stops a note being found (keep_preset reports it).
 */
export function presetNamed(
	ref: string,
): undefined | { name: string; preset: Preset; title: string } {
	const bare = ref.trim().replace(POSSESSIVE, "").toLowerCase();
	for (const name of new Set([bare, bare.replace(/\s+list$/, "")])) {
		const preset = presetOrNone(name);
		if (preset?.title) {
			const titled = getModel()
				.top()
				.some((n) => sameTitle(n.title, ref) || sameTitle(n.title, bare));
			return titled ? undefined : { name, preset, title: preset.title };
		}
	}
	return undefined;
}

function presetOrNone(name: string): Preset | undefined {
	try {
		return getPresets().get(name);
	} catch (error) {
		if (!(error instanceof KeepError)) {
			throw error;
		}
		log(`presets: ${errorText(error)}`);
		return undefined;
	}
}
