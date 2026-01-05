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
			// A leaf with our view already exists, use that
			leaf = leaves[0];
		} else {
			// Our view could not be found in the workspace, create a new leaf
			// in the right sidebar for it (or 'tab' for main area)
			leaf = workspace.getLeaf('tab');
			await leaf.setViewState({ type: CALENDAR_VIEW_TYPE, active: true });
		}

		// "Reveal" the leaf in case it is in a collapsed sidebar
		workspace.revealLeaf(leaf);
	}
}