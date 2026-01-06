import { ItemView, WorkspaceLeaf } from "obsidian";
import { Calendar } from '@fullcalendar/core';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import listPlugin from '@fullcalendar/list';
import interactionPlugin, { Draggable } from '@fullcalendar/interaction';
import { TFile, Vault, ItemView, WorkspaceLeaf } from "obsidian";

export const CALENDAR_VIEW_TYPE = "task-calendar-view";

interface TaskEvent {
    id: string;
    title: string;
    date: string;
    completed: boolean;
}

export class CalendarView extends ItemView {
    private calendar: Calendar | null = null;

    constructor(leaf: WorkspaceLeaf) {
        super(leaf);
    }

    getViewType() {
        return CALENDAR_VIEW_TYPE;
    }

    getDisplayText() {
        return "Task Calendar";
    }

    async getTasks(vault: Vault): Promise<TaskEvent[]> {
        const tasks: TaskEvent[] = [];
        const files = vault.getMarkdownFiles();

        // Regex to find:
        // 1. "- [ ]" or "- [x]" (checkbox)
        // 2. The task text
        // 3. The due date emoji ⏳ followed by YYYY-MM-DD
        const taskRegex = /-\s\[(.)\]\s(.*?)⏳\s?(\d{4}-\d{2}-\d{2})/;

        for (const file of files) {
            const content = await vault.read(file);
            const lines = content.split("\n");

            lines.forEach((line, index) => {
                const match = line.match(taskRegex);
                if (match) {
                    const isCompleted = match[1] !== " ";
                    const taskText = match[2].trim();
                    const dueDate = match[3];
                    if (!dueDate) return; // Skip if no due date found

                    tasks.push({
                        id: `${file.path}:${index}`, // Unique ID based on location
                        title: taskText,
                        date: dueDate,
                        completed: isCompleted
                    });
                }
            });
        }

        console.log(`Found ${tasks.length} tasks with due dates.`);
        return tasks;
    }

    async onOpen() {
        const container = this.containerEl.children[1] as HTMLElement;
        container.empty();
        container.addClass('task-dashboard-layout'); // New CSS class

        // 1. Create Sidebar
        const sidebarEl = container.createDiv({ cls: "task-sidebar" });
        sidebarEl.createEl('h3', { text: "Reschedule (Overdue)" });
        const backlogListEl = sidebarEl.createDiv({ cls: "backlog-list" });

        // 2. Create Calendar Container
        const calendarWrapper = container.createDiv({ cls: "task-calendar-wrapper" });
        const calendarEl = calendarWrapper.createDiv({ cls: "task-calendar-container" });

        // Initialize FullCalendar
        // 1. Fetch the tasks
        const tasks = await this.getTasks(this.app.vault);

        // 2. Map them to FullCalendar format
        const calendarEvents = tasks.map(task => ({
            title: task.title,
            start: task.date, // FullCalendar expects 'start'
            allDay: true,     // Tasks are usually all-day
            classNames: task.completed ? ['task-completed'] : ['task-pending'], // CSS classes
            extendedProps: {
                // Store data we need for the click handler
                originalId: task.id,
                completed: task.completed
            }
        }));

        this.calendar = new Calendar(calendarEl, {
            plugins: [dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin],
            initialView: 'dayGridMonth',
            themeSystem: 'bootstrap5',
            editable: true,
            droppable: true,
            headerToolbar: {
                left: 'prev,next today',
                center: 'title',
                right: 'dayGridMonth,timeGridWeek,listWeek'
            },
            events: calendarEvents,
            eventDrop: async (info) => {
                const taskEvent = info.event;
                const newDate = taskEvent.start?.toISOString().split('T')[0]; // Format YYYY-MM-DD
                const originalId = taskEvent.extendedProps.originalId;

                if (newDate && originalId) {
                    await this.updateTaskDate(originalId, newDate);
                }
            },
            eventReceive: async (info) => {
                const newDate = info.event.start?.toISOString().split('T')[0];
                const originalId = info.event.extendedProps.originalId;
                if (newDate && originalId) {
                    await this.updateTaskDate(originalId, newDate);
                    // Remove the temporary element from UI (refresh will handle the real render)
                    info.event.remove();
                }
            },
            eventClick: (info) => {
                this.openTaskLocation(info.event.extendedProps.originalId);
            },
            height: '100%', // Important: Fill the Obsidian pane
        });

        this.calendar.render();

        // Initial load
        await this.refresh();

        // Register Vault events for live reloading
        this.registerEvent(this.app.vault.on('modify', () => this.refresh()));
        this.registerEvent(this.app.vault.on('delete', () => this.refresh()));
        this.registerEvent(this.app.vault.on('create', () => this.refresh()));

        this.backlogContainer = backlogListEl; // Save ref to class property
        await this.refresh();
    }

    async updateTaskDate(id: string, newDate: string) {
        const lastColonIndex = id.lastIndexOf(':');
        const filePath = id.substring(0, lastColonIndex);
        const lineNum = parseInt(id.substring(lastColonIndex + 1));

        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (file instanceof TFile) {
            const content = await this.app.vault.read(file);
            const lines = content.split("\n");
            const lineText = lines[lineNum];

            // Replace the date regex: ⏳ YYYY-MM-DD
            const updatedLine = lineText.replace(/⏳\s?\d{4}-\d{2}-\d{2}/, `⏳ ${newDate}`);

            lines[lineNum] = updatedLine;
            await this.app.vault.modify(file, lines.join("\n"));

            // Note: The 'modify' event will trigger our refresh() automatically!
        }
    }

    async refresh() {
        if (!this.calendar) return;
        const tasks = await this.getTasks(this.app.vault);

        const today = new Date().toISOString().split('T')[0];

        // Filter: Events = future or today; Backlog = past and not completed
        const currentEvents = [];
        const backlogTasks = [];

        tasks.forEach(task => {
            console.log(`Processing task: ${task.title}, Date: ${task.date}, Completed: ${task.completed}`);
            if (!task.completed && task.date < today) {
                backlogTasks.push(task);
            } else {
                // Include all other tasks (future, or completed past) in calendar
                currentEvents.push({
                    title: task.title,
                    start: task.date,
                    allDay: true,
                    classNames: task.completed ? ['task-completed'] : ['task-pending'],
                    extendedProps: { originalId: task.id, completed: task.completed }
                });
            }
        });

        // Update Calendar
        this.calendar.removeAllEvents();
        this.calendar.addEventSource(currentEvents);

        // Update Sidebar
        if (this.backlogContainer) {
            this.backlogContainer.empty();

            // We must re-initialize the Draggable container every time we change DOM elements
            new Draggable(this.backlogContainer, {
                itemSelector: '.fc-event',
                eventData: function (eventEl) {
                    return {
                        title: eventEl.innerText,
                        extendedProps: {
                            originalId: eventEl.getAttribute('data-id')
                        }
                    };
                }
            });
            console.log(`Rendering ${backlogTasks.length} backlog tasks.`);
            backlogTasks.forEach(task => {
                const el = this.backlogContainer.createDiv({ cls: 'fc-event backlog-item' });
                el.innerText = task.title;
                el.setAttribute('data-id', task.id); // store ID for the drop handler
            });
        }
    }

    async openTaskLocation(id: string) {
        // Parse our ID format: "path/to/file.md:lineNumber"
        const lastColonIndex = id.lastIndexOf(':');
        const filePath = id.substring(0, lastColonIndex);
        const lineNum = parseInt(id.substring(lastColonIndex + 1));

        const file = this.app.vault.getAbstractFileByPath(filePath);

        if (file instanceof TFile) {
            const leaf = this.app.workspace.getLeaf(false);
            await leaf.openFile(file);

            // Move cursor to the specific line
            // We need to cast the view to 'MarkdownView' to access the editor
            const view = leaf.view as any;
            if (view.editor) {
                view.editor.setCursor({ line: lineNum, ch: 0 });
                view.editor.scrollIntoView({ from: { line: lineNum, ch: 0 }, to: { line: lineNum, ch: 0 } }, true);

                // Optional: Highlight the line briefly
                const editor = view.editor;
                const originalLineClass = editor.lineInfo(lineNum).handle;
                // (Visual highlighting usually requires more complex CSS logic, 
                // but setting the cursor is sufficient for navigation now)
            }
        }
    }

    async onClose() {
        if (this.calendar) {
            this.calendar.destroy();
        }
    }
}