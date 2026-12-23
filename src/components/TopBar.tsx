import { useMemo, useRef, useState } from "react";
import { cn } from "../lib/utils";
import { useAppStore } from "../store";
import { BoardRepoFilter } from "./BoardRepoFilter";
import { SidebarToggle, useSidebarOpen } from "./SidebarToggle";
import { SyncIndicator } from "./SyncIndicator";
import { Dropdown } from "./ui/Dropdown";
import { Icon } from "./ui/Icon";

export function TopBar() {
	const active = useAppStore((s) => s.active);
	const wide = useAppStore((s) => s.wide);
	const updateActive = useAppStore((s) => s.updateActive);
	const saveActive = useAppStore((s) => s.saveActive);
	const deleteNote = useAppStore((s) => s.deleteNote);
	const createNote = useAppStore((s) => s.createNote);
	const togglePin = useAppStore((s) => s.togglePin);
	const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
	const sidebarDocked = useSidebarOpen() && wide;
	const pinned = useAppStore((s) => s.notes.some((n) => n.id === s.activeId && n.pinned));
	const view = useAppStore((s) => s.view);
	const setView = useAppStore((s) => s.setView);
	const prGroups = useAppStore((s) => s.prGroups);
	const config = useAppStore((s) => s.config);
	const persistToolbarCollapsed = useAppStore((s) => s.persistToolbarCollapsed);

	const allRepos = useMemo(() => {
		const seen = new Set<string>();
		for (const g of prGroups) {
			for (const pr of g.prs) seen.add(pr.repo);
		}
		return [...seen].sort();
	}, [prGroups]);

	const [editing, setEditing] = useState(false);
	const titleBeforeEdit = useRef("");

	const commitTitle = () => {
		setEditing(false);
		if (active && !active.title.trim()) updateActive({ title: "Untitled" });
		void saveActive();
	};

	const startEditing = () => {
		if (!active) {
			titleBeforeEdit.current = "Untitled";
			void createNote().then(() => {
				setEditing(true);
			});
			return;
		}
		titleBeforeEdit.current = active.title;
		setEditing(true);
	};

	const title = active?.title ?? "Untitled";

	return (
		<header data-tauri-drag-region className="flex h-11 shrink-0 items-center gap-1 pr-2">
			{/* The title is only as wide as its text; the space after it drags the window. */}
			<div
				className={cn(
					"flex h-full min-w-0 flex-1 items-center gap-1",
					sidebarDocked ? "pl-3" : "drag-header-pad pl-2",
				)}
				data-tauri-drag-region
			>
				{!sidebarDocked && <SidebarToggle />}
				{view === "notes" &&
					(editing ? (
						<input
							ref={(el) => {
								if (el) el.focus();
							}}
							value={active?.title ?? ""}
							onChange={(e) => updateActive({ title: e.currentTarget.value })}
							onBlur={commitTitle}
							onKeyDown={(e) => {
								if (e.key === "Enter") commitTitle();
								if (e.key === "Escape") {
									updateActive({ title: titleBeforeEdit.current });
									setEditing(false);
								}
							}}
							className="h-7 min-w-0 flex-1 bg-transparent text-[13px] font-semibold tracking-tight outline-none"
							placeholder="Untitled"
						/>
					) : (
						<button
							type="button"
							title="Note title"
							onMouseDown={(e) => e.preventDefault()}
							onClick={startEditing}
							onDoubleClick={(e) => e.preventDefault()}
							className="h-7 min-w-0 truncate rounded px-1 text-left text-[13px] font-semibold tracking-tight transition-colors hover:bg-[color-mix(in_oklab,var(--ink)_8%,transparent)]"
						>
							{title}
						</button>
					))}
				<div data-tauri-drag-region className="h-full min-w-5 flex-1" />
			</div>

			<div className="flex shrink-0 items-center gap-1.5">
				{view === "board" && <BoardRepoFilter allRepos={allRepos} />}
				<div className="flex shrink-0 items-center gap-0.5 rounded-lg bg-[var(--surface-muted)] p-0.5">
					<button
						type="button"
						title="Scratchpad"
						onClick={() => setView("notes")}
						className={cn(
							"flex h-6 items-center rounded-md px-2 text-[11px] font-medium transition-colors",
							view === "notes"
								? "bg-[var(--surface-raised)] text-[var(--ink)] shadow-1"
								: "text-[var(--ink-secondary)] hover:text-[var(--ink)]",
						)}
					>
						<span className="hidden min-[480px]:inline">Scratchpad</span>
						<span className="min-[480px]:hidden">Notes</span>
					</button>
					<button
						type="button"
						title="Kanban"
						onClick={() => setView("board")}
						className={cn(
							"flex h-6 items-center rounded-md px-2 text-[11px] font-medium transition-colors",
							view === "board"
								? "bg-[var(--surface-raised)] text-[var(--ink)] shadow-1"
								: "text-[var(--ink-secondary)] hover:text-[var(--ink)]",
						)}
					>
						Kanban
					</button>
				</div>
				<SyncIndicator />
			</div>

			<div className="flex shrink-0 items-center gap-0.5">
				{view === "board" && (
					<span className="mr-1 hidden items-center gap-1 text-[11px] text-tertiary min-[420px]:flex">
						<Icon name="refresh" className="h-3 w-3" />
						Auto-syncs
					</span>
				)}
				{view === "notes" && (
					<button
						type="button"
						title="New note"
						onClick={() => void createNote()}
						className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[color-mix(in_oklab,var(--ink)_8%,transparent)] hover:text-[var(--ink)]"
					>
						<Icon name="plus" className="h-4 w-4" />
					</button>
				)}
				<Dropdown
					trigger={
						<button
							type="button"
							title={view === "notes" ? "Note options" : "Board options"}
							className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[color-mix(in_oklab,var(--ink)_8%,transparent)] hover:text-[var(--ink)]"
						>
							<Icon name="more" className="h-4 w-4" />
						</button>
					}
					items={[
						...(view === "notes"
							? [
									{
										key: "pin",
										label: pinned ? "Unpin note" : "Pin note",
										icon: <Icon name="pin" className="h-4 w-4" />,
										onClick: () => {
											if (active) void togglePin(active.id);
										},
									},
									{
										key: "toolbar",
										label: config?.toolbarCollapsed ? "Show formatting" : "Hide formatting",
										icon: <Icon name="format" />,
										onClick: () => void persistToolbarCollapsed(!config?.toolbarCollapsed),
									},
								]
							: []),
						{
							key: "settings",
							label: "Settings",
							icon: <Icon name="settings" className="h-4 w-4" />,
							onClick: () => setSettingsOpen(true),
						},
						...(view === "notes"
							? [
									{
										key: "delete",
										label: "Delete note",
										icon: <Icon name="trash" className="h-4 w-4" />,
										onClick: () => {
											if (active) void deleteNote(active.id);
										},
										danger: true,
										separator: true,
									},
								]
							: []),
					]}
				/>
			</div>
		</header>
	);
}
