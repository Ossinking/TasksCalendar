import { Plugin, WorkspaceLeaf } from "obsidian";
import { CalendarView, CALENDAR_VIEW_TYPE } from "./calendarView";

export default class TaskCalendarPlugin extends Plugin {
	async onload() {
		// 1. Register the custom view
		this.registerView(
			CALENDAR_VIEW_TYPE,
			(leaf) => new CalendarView(leaf)
		);

		// 2. Add a ribbon icon to open the view
		this.addRibbonIcon("calendar-with-checkmark", "Open Task Calendar", () => {
			this.activateView();
		});
	}

	async onunload() {
		// Obsidian handles view cleanup automatically usually, but good practice
	}

	async activateView() {
		const { workspace } = this.app;

		let leaf: WorkspaceLeaf | null = null;
		const leaves = workspace.getLeavesOfType(CALENDAR_VIEW_TYPE);

		if (leaves.length > 0) {
			// FIX: explicitly handle the undefined case
			leaf = leaves[0]!;
		} else {
			leaf = workspace.getLeaf('tab');
			await leaf.setViewState({ type: CALENDAR_VIEW_TYPE, active: true });
		}

		// FIX: Check if leaf is not null before revealing
		if (leaf) {
			workspace.revealLeaf(leaf);
		}
	}
}