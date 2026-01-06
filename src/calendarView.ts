import { ItemView, WorkspaceLeaf, TFile, Vault, Modal, Notice, Setting } from "obsidian";
import { Calendar } from '@fullcalendar/core';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import listPlugin from '@fullcalendar/list';
import interactionPlugin from '@fullcalendar/interaction';

export const CALENDAR_VIEW_TYPE = "task-calendar-view";

// --- Interfaces ---
interface TaskEvent {
    id: string;
    title: string;
    date: string;
    completed: boolean;
    file: TFile;    // Reference to file
    header: string; // The section header (category)
    color: string;  // Computed color
}

interface ProjectFile {
    file: TFile;
    name: string;
    color: string;
}

export class CalendarView extends ItemView {
    private calendar: Calendar | null = null;
    private timelineContainer: HTMLElement | null = null;
    private projectListContainer: HTMLElement | null = null;

    // State
    private currentProject: ProjectFile | null = null;

    constructor(leaf: WorkspaceLeaf) {
        super(leaf);
    }

    getViewType() { return CALENDAR_VIEW_TYPE; }
    getDisplayText() { return "Task Dashboard"; }

    // --- Helper: Generate Consistent Color from String ---
    stringToColor(str: string): string {
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            hash = str.charCodeAt(i) + ((hash << 5) - hash);
        }
        // Use HSL for nice distinguishable colors (Hue 0-360, Saturation 70%, Lightness 45%)
        const h = Math.abs(hash % 360);
        return `hsl(${h}, 70%, 45%)`;
    }

    // --- 1. Fetch Projects (Files with tags) ---
    async getProjects(vault: Vault): Promise<ProjectFile[]> {
        const files = vault.getMarkdownFiles();
        const projects: ProjectFile[] = [];

        for (const file of files) {
            // Read cache to check for tags #Project or #PLAN
            const cache = this.app.metadataCache.getFileCache(file);
            const tags = cache?.tags?.map(t => t.tag) || [];

            // Case insensitive check
            if (tags.some(t => t.match(/#project/i) || t.match(/#plan/i))) {
                projects.push({
                    file: file,
                    name: file.basename,
                    color: this.stringToColor(file.basename)
                });
            }
        }
        return projects;
    }

    // --- 2. Fetch Tasks (With Context/Color) ---
    async getTasks(vault: Vault): Promise<TaskEvent[]> {
        const tasks: TaskEvent[] = [];
        const files = vault.getMarkdownFiles();

        // Regex: - [ ] Task Text ⏳ 2023-01-01
        const taskRegex = /-\s\[(.)\]\s(.*?)⏳\s?(\d{4}-\d{2}-\d{2})/;

        for (const file of files) {
            const content = await vault.read(file);
            const lines = content.split("\n");
            let currentHeader = "General"; // Default category

            // Generate color for this file
            const fileColor = this.stringToColor(file.basename);

            lines.forEach((line, index) => {
                // Track Headers (Categories)
                if (line.trim().startsWith("#")) {
                    currentHeader = line.replace(/#/g, '').trim();
                }

                const match = line.match(taskRegex);
                if (match) {
                    tasks.push({
                        id: `${file.path}:${index}`,
                        title: match[2]!.trim(),
                        date: match[3]!, // Keep as String
                        completed: match[1] !== " ",
                        file: file,
                        header: currentHeader,
                        color: fileColor
                    });
                }
            });
        }
        return tasks;
    }

    async onOpen() {
        const container = this.containerEl.children[1] as HTMLElement;
        container.empty();
        container.addClass('task-dashboard-layout');

        // --- COL 1: Projects Sidebar ---
        const projectsEl = container.createDiv({ cls: "project-sidebar" });
        projectsEl.createEl('h3', { text: "Projects & Plans" });
        this.projectListContainer = projectsEl.createDiv();

        // --- COL 2: Timeline View ---
        const timelinePanel = container.createDiv({ cls: "timeline-panel" });

        // Header with "Add Task" button
        const timelineHeader = timelinePanel.createDiv({ cls: "timeline-header" });
        const titleSpan = timelineHeader.createEl("span", { text: "Timeline" });
        titleSpan.style.fontWeight = "bold";

        const appendBtn = timelineHeader.createEl("button", { cls: "timeline-btn", text: "+ Add Task" });
        appendBtn.onclick = () => this.openAddTaskModal();

        // Content Area
        const relativeWrapper = timelinePanel.createDiv({ cls: "timeline-content" });
        relativeWrapper.createDiv({ cls: "timeline-line-track" }); // The vertical gray line
        this.timelineContainer = relativeWrapper;

        // --- COL 3: Calendar ---
        const calendarWrapper = container.createDiv({ cls: "task-calendar-wrapper" });
        const calendarEl = calendarWrapper.createDiv({ cls: "task-calendar-container" });

        this.calendar = new Calendar(calendarEl, {
            plugins: [dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin],
            initialView: 'dayGridMonth',
            editable: true,
            headerToolbar: {
                left: 'prev,next today',
                center: 'title',
                right: 'dayGridMonth,listWeek'
            },
            eventClick: (info) => this.openTaskLocation(info.event.extendedProps.originalId),
            eventDrop: async (info) => {
                const newDate = info.event.start?.toISOString().split('T')[0];
                const originalId = info.event.extendedProps.originalId;
                if (newDate && originalId) await this.updateTaskDate(originalId, newDate);
            },
            height: '100%',
        });

        this.calendar.render();

        // Initial Render
        await this.refresh();

        // Listeners
        this.registerEvent(this.app.vault.on('modify', () => this.refresh()));
    }

    // --- MAIN REFRESH LOGIC ---
    async refresh() {
        if (!this.calendar) return;

        const tasks = await this.getTasks(this.app.vault);
        const projects = await this.getProjects(this.app.vault);
        console.log("Projects:", projects.length, "Tasks:", tasks.length);
        // 1. Render Projects List
        if (this.projectListContainer) {
            this.projectListContainer.empty();

            // "Show All" Option
            const allBtn = this.projectListContainer.createDiv({ cls: "project-item", text: "All Projects" });
            if (!this.currentProject) allBtn.addClass("active");
            allBtn.onclick = () => { this.currentProject = null; this.refresh(); };

            projects.forEach(p => {
                const pItem = this.projectListContainer!.createDiv({ cls: "project-item", text: p.name });
                pItem.style.borderLeftColor = p.color;

                if (this.currentProject?.file.path === p.file.path) pItem.addClass("active");

                pItem.onclick = () => {
                    this.currentProject = p;
                    this.refresh();
                };
            });
        }

        // 2. Filter Tasks based on Selection
        let filteredTasks = tasks;
        if (this.currentProject) {
            filteredTasks = tasks.filter(t => t.file.path === this.currentProject!.file.path);
        }

        // 3. Update Calendar
        const calendarEvents = filteredTasks.map(task => ({
            title: task.title,
            start: task.date,
            allDay: true,
            backgroundColor: task.color, // Apply Project Color
            borderColor: task.color,
            classNames: task.completed ? ['task-completed'] : ['task-pending'],
            extendedProps: { originalId: task.id }
        }));

        this.calendar.removeAllEvents();
        this.calendar.addEventSource(calendarEvents);

        // 4. Update Timeline
        this.renderTimeline(filteredTasks);
    }

    renderTimeline(tasks: TaskEvent[]) {
        if (!this.timelineContainer) return;
        // Keep the track line, clear the cards
        const track = this.timelineContainer.querySelector('.timeline-line-track');
        this.timelineContainer.empty();
        if (track) this.timelineContainer.appendChild(track);

        if (tasks.length === 0) {
            this.timelineContainer.createDiv({
                text: "No tasks found.",
                attr: { style: "padding:20px; color:var(--text-muted);" }
            });
            return;
        }

        // Sort by Date
        tasks.sort((a, b) => a.date.localeCompare(b.date));

        tasks.forEach(task => {
            const card = this.timelineContainer!.createDiv({ cls: "timeline-card" });

            // Colored Dot
            const dot = card.createDiv({ cls: "timeline-dot" });
            dot.style.backgroundColor = task.color;

            // Header/Category Meta
            const meta = card.createDiv({ cls: "timeline-meta" });
            meta.createSpan({ text: task.header }); // Category
            meta.createSpan({ text: task.date });   // Date

            // Title
            const title = card.createDiv();
            title.createEl("strong", { text: task.title });

            if (task.completed) {
                title.style.textDecoration = "line-through";
                title.style.opacity = "0.6";
            }

            // Click to jump
            card.onclick = () => this.openTaskLocation(task.id);
        });
    }

    openAddTaskModal() {
        if (!this.currentProject) {
            new Notice("Please select a project first to append a task.");
            return;
        }
        new AddTaskModal(this.app, this.currentProject.file).open();
    }

    // --- Helpers from previous step ---
    async updateTaskDate(id: string, newDate: string) {
        const lastColonIndex = id.lastIndexOf(':');
        const filePath = id.substring(0, lastColonIndex);
        const lineNum = parseInt(id.substring(lastColonIndex + 1));
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (file instanceof TFile) {
            const content = await this.app.vault.read(file);
            const lines = content.split("\n");
            // Regex match ⏳ YYYY-MM-DD
            lines[lineNum] = lines[lineNum]!.replace(/⏳\s?\d{4}-\d{2}-\d{2}/, `⏳ ${newDate}`);
            await this.app.vault.modify(file, lines.join("\n"));
        }
    }

    async openTaskLocation(id: string) {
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

// --- 3. The Modal for Adding Tasks ---
class AddTaskModal extends Modal {
    targetFile: TFile;
    result: string;
    date: string;

    constructor(app: any, file: TFile) {
        super(app);
        this.targetFile = file;
        this.result = "";
        this.date = new Date().toISOString().split('T')[0]!;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.createEl("h2", { text: `Add Task to ${this.targetFile.basename}` });

        new Setting(contentEl)
            .setName("Task Name")
            .addText((text) =>
                text.onChange((value) => { this.result = value; })
            );

        new Setting(contentEl)
            .setName("Due Date")
            .addText((text) =>
                text.setValue(this.date)
                    .onChange((value) => { this.date = value; })
            );

        new Setting(contentEl)
            .addButton((btn) =>
                btn
                    .setButtonText("Add Task")
                    .setCta()
                    .onClick(async () => {
                        this.close();
                        await this.appendTask();
                    })
            );
    }

    async appendTask() {
        if (!this.result) return;
        // Format: - [ ] Task Name ⏳ YYYY-MM-DD
        const lineToAppend = `\n- [ ] ${this.result} ⏳ ${this.date}`;
        await this.app.vault.append(this.targetFile, lineToAppend);
        new Notice(`Task added to ${this.targetFile.basename}`);
    }

    onClose() {
        const { contentEl } = this;
        contentEl.empty();
    }
}