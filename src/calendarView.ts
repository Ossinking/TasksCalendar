import { ItemView, WorkspaceLeaf, TFile, Vault, Modal, Notice, Setting, Menu } from "obsidian";
import { Calendar } from '@fullcalendar/core';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import listPlugin from '@fullcalendar/list';
import interactionPlugin, { Draggable } from '@fullcalendar/interaction';

export const CALENDAR_VIEW_TYPE = "task-calendar-view";

// --- Interfaces ---
interface TaskEvent {
    id: string;
    title: string;
    date: string | null; // Date can be null for unscheduled tasks
    completed: boolean;
    file: TFile;
    header: string;
    color: string;
}

interface ProjectFile {
    file: TFile;
    name: string;
    color: string;
}

type TabType = 'timeline' | 'unscheduled' | 'overdue';

export class CalendarView extends ItemView {
    private calendar: Calendar | null = null;
    private timelineContainer: HTMLElement | null = null;
    private projectListContainer: HTMLElement | null = null;

    // State
    private currentProject: ProjectFile | null = null;
    private activeTab: TabType = 'timeline';
    private showCompletedHistory: boolean = false;


    constructor(leaf: WorkspaceLeaf) {
        super(leaf);
    }

    getViewType() { return CALENDAR_VIEW_TYPE; }
    getDisplayText() { return "Task Dashboard"; }

    stringToColor(str: string): string {
        let hash = 0;
        for (let i = 0; i < str.length; i++) hash = str.charCodeAt(i) + ((hash << 5) - hash);
        const h = Math.abs(hash % 360);
        return `hsl(${h}, 70%, 45%)`;
    }

    async getProjects(vault: Vault): Promise<ProjectFile[]> {
        const files = vault.getMarkdownFiles();
        const projects: ProjectFile[] = [];
        for (const file of files) {
            const cache = this.app.metadataCache.getFileCache(file);
            const tags = cache?.frontmatter?.tags || [];
            if (!tags || tags.length === 0) continue;

            if (tags.some(t => t.match(/Project/i) || t.match(/PLAN/i))) {
                projects.push({ file: file, name: file.basename, color: this.stringToColor(file.basename) });
            }
        }
        return projects;
    }

    async toggleTaskStatus(id: string, currentlyCompleted: boolean) {
        const lastColonIndex = id.lastIndexOf(':');
        const filePath = id.substring(0, lastColonIndex);
        const lineNum = parseInt(id.substring(lastColonIndex + 1));
        const file = this.app.vault.getAbstractFileByPath(filePath);

        if (file instanceof TFile) {
            const content = await this.app.vault.read(file);
            const lines = content.split("\n");
            let line = lines[lineNum]!;
            const today = new Date().toISOString().split('T')[0];

            if (currentlyCompleted) {
                // Mark Undone: - [x] -> - [ ]
                line = line.replace(/- \[x\]/, '- [ ]');
                // Optional: Remove completion date if it exists
                line = line.replace(/✅\s?\d{4}-\d{2}-\d{2}/, '');
            } else {
                // Mark Done: - [ ] -> - [x]
                line = line.replace(/- \[ \]/, '- [x]');
                // Append Completion Date: ✅ YYYY-MM-DD
                if (!line.includes('✅')) {
                    line = `${line} ✅ ${today}`;
                }
            }

            lines[lineNum] = line;
            await this.app.vault.modify(file, lines.join("\n"));
            new Notice(currentlyCompleted ? "Task marked undone" : "Task completed!");
        }
    }

    async getTasks(vault: Vault): Promise<TaskEvent[]> {
        const tasks: TaskEvent[] = [];
        const files = vault.getMarkdownFiles();

        // Regex 1: With Date -> ⏳ YYYY-MM-DD
        const dateRegex = /-\s\[(.)\]\s(.*?)⏳\s?(\d{4}-\d{2}-\d{2})/;
        // Regex 2: No Date (Catch-all for incomplete tasks) -> - [ ] Task Text (no emoji)
        const noDateRegex = /-\s\[(.)\]\s(.*?)$/;

        for (const file of files) {
            const content = await vault.read(file);
            const lines = content.split("\n");
            let currentHeader = "General";
            const fileColor = this.stringToColor(file.basename);

            lines.forEach((line, index) => {
                if (line.trim().startsWith("#")) currentHeader = line.replace(/#/g, '').trim();

                const dateMatch = line.match(dateRegex);
                const noDateMatch = line.match(noDateRegex);

                if (dateMatch) {
                    tasks.push({
                        id: `${file.path}:${index}`,
                        title: dateMatch[2].trim(),
                        date: dateMatch[3],
                        completed: dateMatch[1] !== " ",
                        file: file, header: currentHeader, color: fileColor
                    });
                } else if (noDateMatch) {
                    // Only add if NOT completed (we don't care about old completed unscheduled tasks)
                    if (noDateMatch[1] === " " && !line.includes('⏳')) {
                        tasks.push({
                            id: `${file.path}:${index}`,
                            title: noDateMatch[2].trim(),
                            date: null, // Unscheduled
                            completed: false,
                            file: file, header: currentHeader, color: fileColor
                        });
                    }
                }
            });
        }
        return tasks;
    }

    async onOpen() {
        const container = this.containerEl.children[1] as HTMLElement;
        container.empty();
        container.addClass('task-dashboard-layout');

        // --- COL 1: Projects ---
        const projectsEl = container.createDiv({ cls: "project-sidebar" });
        projectsEl.createEl('h3', { text: "Projects & Plans" });
        this.projectListContainer = projectsEl.createDiv();

        // --- COL 2: Middle Panel (Tabs) ---
        const timelinePanel = container.createDiv({ cls: "timeline-panel" });

        // 2a. Tab Header
        const header = timelinePanel.createDiv({ cls: "timeline-header" });
        const tabBar = header.createDiv({ cls: "timeline-tab-bar" });

        const tabs: { id: TabType, label: string }[] = [
            { id: 'timeline', label: 'Timeline' },
            { id: 'unscheduled', label: 'Unscheduled' },
            { id: 'overdue', label: 'Overdue' }
        ];

        tabs.forEach(tab => {
            const btn = tabBar.createEl('button', { cls: `timeline-tab ${this.activeTab === tab.id ? 'active' : ''}`, text: tab.label });
            btn.onclick = () => {
                this.activeTab = tab.id;
                // Update active classes
                tabBar.querySelectorAll('.timeline-tab').forEach(b => b.removeClass('active'));
                btn.addClass('active');
                this.refresh(); // Re-render content
            };
        });

        const controls = header.createDiv({ cls: "timeline-controls" });
        const toggleLabel = controls.createEl("label");
        const toggleInput = toggleLabel.createEl("input", { type: "checkbox" });
        toggleInput.checked = this.showCompletedHistory;
        toggleInput.onchange = () => {
            this.showCompletedHistory = toggleInput.checked;
            this.refresh();
        };
        toggleLabel.createSpan({ text: "Show Old Completed" });

        // Add Button (moved here for space)
        const appendBtn = controls.createEl("button", { cls: "timeline-btn", text: "+" });
        appendBtn.onclick = () => this.openAddTaskModal();


        // 3. Content Area
        this.timelineContainer = timelinePanel.createDiv({ cls: "timeline-content" });

        // --- COL 3: Calendar ---
        const calendarWrapper = container.createDiv({ cls: "task-calendar-wrapper" });
        const calendarEl = calendarWrapper.createDiv({ cls: "task-calendar-container" });

        this.calendar = new Calendar(calendarEl, {
            plugins: [dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin],
            initialView: 'dayGridMonth',
            editable: true,
            droppable: true, // Allow dropping from Overdue/Unscheduled
            headerToolbar: { left: 'prev,next today', center: 'title', right: 'dayGridMonth,listWeek' },
            eventClick: (info) => this.openTaskLocation(info.event.extendedProps.originalId),

            // Handle DROP (Assigning a date to unscheduled/overdue)
            eventReceive: async (info) => {
                const newDate = info.event.start?.toISOString().split('T')[0];
                const originalId = info.event.extendedProps.originalId;
                if (newDate && originalId) {
                    await this.updateTaskDate(originalId, newDate); // Will write to file
                    info.event.remove(); // Remove temp event, refresh() will show real one
                }
            },

            // Handle MOVE (Rescheduling existing)
            eventDrop: async (info) => {
                const newDate = info.event.start?.toISOString().split('T')[0];
                const originalId = info.event.extendedProps.originalId;
                if (newDate && originalId) await this.updateTaskDate(originalId, newDate);
            },
            eventDidMount: (info) => {
                info.el.addEventListener('contextmenu', (e) => {
                    e.preventDefault(); // Stop browser menu
                    const menu = new Menu();

                    const isCompleted = info.event.extendedProps.completed;

                    menu.addItem((item) =>
                        item
                            .setTitle(isCompleted ? "Mark Undone" : "Mark Done")
                            .setIcon(isCompleted ? "undo" : "check-in-circle")
                            .onClick(async () => {
                                await this.toggleTaskStatus(info.event.extendedProps.originalId, isCompleted);
                            })
                    );

                    menu.addItem((item) =>
                        item.setTitle("Go to File").setIcon("go-to-file").onClick(() => {
                            this.openTaskLocation(info.event.extendedProps.originalId);
                        })
                    );

                    menu.showAtPosition({ x: e.pageX, y: e.pageY });
                });
            },
            height: '100%',
        });

        this.calendar.render();
        await this.refresh();
        this.registerEvent(this.app.vault.on('modify', () => this.refresh()));
    }

    async refresh() {
        if (!this.calendar) return;

        const allTasks = await this.getTasks(this.app.vault);
        const projects = await this.getProjects(this.app.vault);
        const today = new Date().toISOString().split('T')[0];

        // 1. Filter by Project
        let filteredTasks = allTasks;
        if (this.currentProject) {
            filteredTasks = allTasks.filter(t => t.file.path === this.currentProject!.file.path);
        }

        // 2. Render Project List
        if (this.projectListContainer) {
            this.projectListContainer.empty();
            const allBtn = this.projectListContainer.createDiv({ cls: "project-item", text: "All Projects" });
            if (!this.currentProject) allBtn.addClass("active");
            allBtn.onclick = () => { this.currentProject = null; this.refresh(); };

            projects.forEach(p => {
                const pItem = this.projectListContainer!.createDiv({ cls: "project-item", text: p.name });
                pItem.style.borderLeftColor = p.color;
                if (this.currentProject?.file.path === p.file.path) pItem.addClass("active");
                pItem.onclick = () => { this.currentProject = p; this.refresh(); };
            });
        }

        // 3. Update Calendar (Only show Scheduled Tasks)
        const scheduledTasks = filteredTasks.filter(t => t.date !== null);

        const calendarEvents = scheduledTasks.map(task => ({
            title: task.title,
            start: task.date!,
            allDay: true,
            backgroundColor: task.color,
            borderColor: task.color,
            classNames: task.completed ? ['task-completed'] : ['task-pending'],
            extendedProps: { originalId: task.id }
        }));

        this.calendar.removeAllEvents();
        this.calendar.addEventSource(calendarEvents);

        // 4. Update Middle Panel based on Tabs
        this.renderMiddlePanel(filteredTasks, today);
    }

    renderMiddlePanel(tasks: TaskEvent[], today: string) {
        if (!this.timelineContainer) return;
        this.timelineContainer.empty();

        const createCheckbox = (container: HTMLElement, task: TaskEvent) => {
            const cb = container.createEl("input", { type: "checkbox", cls: "task-checkbox" });
            cb.checked = task.completed;
            cb.onclick = (e) => { e.stopPropagation(); this.toggleTaskStatus(task.id, task.completed); };
        };

        const unscheduledTasks = tasks.filter(t => t.date === null);
        const overdueTasks = tasks.filter(t => t.date !== null && t.date! < today && !t.completed);

        if (this.activeTab === 'timeline') {
            // 1. FILTER: Logic for "Timeline"
            let timelineTasks = tasks.filter(t => t.date !== null);

            // Hide Old Completed Tasks (Older than Today)
            if (!this.showCompletedHistory) {
                timelineTasks = timelineTasks.filter(t => {
                    if (!t.completed) return true; // Always show pending
                    return t.date! >= today;       // Only show completed if it was done Today or Future
                });
            }

            // Sort by Date
            timelineTasks.sort((a, b) => a.date!.localeCompare(b.date!));

            if (timelineTasks.length === 0) {
                this.timelineContainer.createDiv({ text: "No tasks to show.", attr: { style: "padding:20px; color:var(--text-muted);" } });
                return;
            }

            // 2. GROUP: Group tasks by Date
            const groupedTasks: Record<string, TaskEvent[]> = {};
            timelineTasks.forEach(task => {
                const dateKey = task.date!;
                if (!groupedTasks[dateKey]) groupedTasks[dateKey] = [];
                groupedTasks[dateKey].push(task);
            });

            // 3. RENDER: Iterate Groups
            this.timelineContainer.createDiv({ cls: "timeline-line-track" }); // The vertical line background

            for (const [date, groupTasks] of Object.entries(groupedTasks)) {
                // Render Group Header
                const dateObj = new Date(date);
                const dayName = dateObj.toLocaleDateString(undefined, { weekday: 'long' }); // e.g., "Monday"
                const fancyDate = dateObj.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); // e.g., "Jan 12"

                // Special labels
                let label = `${dayName}, ${fancyDate}`;
                if (date === today) label = `📅 Today (${fancyDate})`;

                const groupEl = this.timelineContainer.createDiv({ cls: "timeline-group" });
                groupEl.createDiv({ cls: "timeline-group-header", text: label });

                // Render Tasks in this Group
                groupTasks.forEach(task => {
                    const card = groupEl.createDiv({ cls: "timeline-card" });

                    const headerRow = card.createDiv({ cls: "timeline-card-header" });
                    createCheckbox(headerRow, task);

                    const meta = headerRow.createDiv({ cls: "timeline-meta" });
                    meta.createSpan({ text: task.header });
                    // We don't need to show date inside the card anymore, it's in the header!

                    const dot = card.createDiv({ cls: "timeline-dot" });
                    dot.style.backgroundColor = task.color;

                    const title = card.createDiv({ cls: "timeline-card-title" });
                    title.createEl("span", { text: task.title });

                    if (task.completed) {
                        title.style.textDecoration = "line-through";
                        title.style.opacity = "0.6";
                    }
                    card.onclick = () => this.openTaskLocation(task.id);
                });
            }

        } else {
            // ... (Unscheduled / Overdue logic remains the same) ...
            const tasksToShow = this.activeTab === 'unscheduled' ? unscheduledTasks : overdueTasks;
            if (tasksToShow.length === 0) {
                this.timelineContainer.createDiv({ text: "No tasks in this list.", attr: { style: "padding:20px; color:var(--text-muted);" } });
                return;
            }

            new Draggable(this.timelineContainer, {
                itemSelector: '.backlog-item',
                eventData: function (eventEl) {
                    return {
                        title: eventEl.innerText,
                        extendedProps: { originalId: eventEl.getAttribute('data-id') }
                    };
                }
            });

            tasksToShow.forEach(task => {
                const el = this.timelineContainer!.createDiv({ cls: 'backlog-item' });
                createCheckbox(el, task);
                const span = el.createSpan({ text: " " + task.title });
                el.setAttribute('data-id', task.id);
                el.style.borderLeft = `4px solid ${task.color}`;
                if (this.activeTab === 'overdue') {
                    const dateSpan = el.createSpan({ text: ` (${task.date})` });
                    dateSpan.style.fontSize = "0.8em";
                    dateSpan.style.color = "var(--text-error)";
                }
            });
        }
    }

    async updateTaskDate(id: string, newDate: string) {
        const lastColonIndex = id.lastIndexOf(':');
        const filePath = id.substring(0, lastColonIndex);
        const lineNum = parseInt(id.substring(lastColonIndex + 1));
        const file = this.app.vault.getAbstractFileByPath(filePath);

        if (file instanceof TFile) {
            const content = await this.app.vault.read(file);
            const lines = content.split("\n");
            const line = lines[lineNum];

            // 1. Check if it already has a date
            if (line.match(/⏳\s?\d{4}-\d{2}-\d{2}/)) {
                lines[lineNum] = line.replace(/⏳\s?\d{4}-\d{2}-\d{2}/, `⏳ ${newDate}`);
            } else {
                // 2. Unscheduled: Append date to end
                lines[lineNum] = `${line} ⏳ ${newDate}`;
            }
            await this.app.vault.modify(file, lines.join("\n"));
        }
    }

    // ... openTaskLocation, openAddTaskModal (Keep these same as before) ...
    openAddTaskModal() {
        if (!this.currentProject) {
            new Notice("Please select a project first.");
            return;
        }
        new AddTaskModal(this.app, this.currentProject.file).open();
    }

    async openTaskLocation(id: string) {
        // ... (Same logic as previous step) ...
        const lastColonIndex = id.lastIndexOf(':');
        const filePath = id.substring(0, lastColonIndex);
        const lineNum = parseInt(id.substring(lastColonIndex + 1));
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (file instanceof TFile) {
            const leaf = this.app.workspace.getLeaf(false);
            await leaf.openFile(file);
            const view = leaf.view as any;
            if (view.editor) {
                view.editor.setCursor({ line: lineNum, ch: 0 });
                view.editor.scrollIntoView({ from: { line: lineNum, ch: 0 }, to: { line: lineNum, ch: 0 } }, true);
            }
        }
    }
}

class AddTaskModal extends Modal {
    // ... (Same as previous step) ...
    targetFile: TFile;
    result: string = "";
    date: string = "";

    constructor(app: any, file: TFile) {
        super(app);
        this.targetFile = file;
        this.date = new Date().toISOString().split('T')[0];
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.createEl("h2", { text: `Add Task to ${this.targetFile.basename}` });
        new Setting(contentEl).setName("Task Name").addText((text) => text.onChange((v) => { this.result = v; }));
        new Setting(contentEl).setName("Due Date").addText((text) => text.setValue(this.date).onChange((v) => { this.date = v; }));
        new Setting(contentEl).addButton((btn) => btn.setButtonText("Add Task").setCta().onClick(async () => { this.close(); await this.appendTask(); }));
    }

    async appendTask() {
        if (!this.result) return;
        const lineToAppend = `\n- [ ] ${this.result} ⏳ ${this.date}`;
        await this.app.vault.append(this.targetFile, lineToAppend);
        new Notice(`Task added.`);
    }
    onClose() { this.contentEl.empty(); }
}