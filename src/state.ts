import { ACTIVITY, CACHE, CHANGES, PRESETS } from "./core/paths.ts";
import { ActivityLog } from "./keep/activity.ts";
import { Browser, type KeepTab } from "./keep/browser.ts";
import { ChangeLog } from "./keep/changeLog.ts";
import { Model } from "./keep/model.ts";
import { PresetStore } from "./keep/presetStore.ts";

/**
 * The daemon's one browser tab, copy of every note and logs, made on first use (so fronts and the bridge, which
 * import this code but never run tools, never load them). Tests swap in their own with useState().
 */
interface State {
	activity: ActivityLog;
	browser: KeepTab;
	changes: ChangeLog;
	model: Model;
	presets: PresetStore;
}

let state: State | undefined;

function current(): State {
	if (!state) {
		const activity = new ActivityLog(ACTIVITY, () => current().model.since);
		const browser = new Browser();
		state = {
			activity,
			browser,
			changes: new ChangeLog(CHANGES),
			model: new Model(browser, {
				cachePath: CACHE,
				onActivity: (events) => {
					activity.record(events);
				},
			}),
			presets: new PresetStore(PRESETS),
		};
	}
	return state;
}

export const getActivity = (): ActivityLog => current().activity;
export const getBrowser = (): KeepTab => current().browser;
export const getChanges = (): ChangeLog => current().changes;
export const getModel = (): Model => current().model;
export const getPresets = (): PresetStore => current().presets;

/** Replace the state (tests). */
export function useState(replacement: State): void {
	state = replacement;
}
