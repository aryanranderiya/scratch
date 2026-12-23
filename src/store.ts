import { create } from "zustand";
import { api } from "./lib/api";
import { splitPinned } from "./lib/notes";
import { loadSymbols } from "./lib/symbols";
import type {
	AppConfig,
	BoardState,
	Note,
	NoteMeta,
	PrGroup,
	SyncStatus,
	Theme,
} from "./lib/types";

export type View = "notes" | "board";

export function applyPlatformClass() {
	const isMac = /mac/i.test(navigator.userAgent);
	document.documentElement.classList.toggle("platform-mac", isMac);
}

const BOARD_HIDDEN_REPOS_KEY = "scratch.board.hiddenRepos";

export function loadBoardHiddenRepos(): string[] {
	try {
		const raw = localStorage.getItem(BOARD_HIDDEN_REPOS_KEY);
		return raw ? (JSON.parse(raw) as string[]) : [];
	} catch {
		return [];
	}
}

export function persistBoardHiddenRepos(repos: string[]) {
	try {
		localStorage.setItem(BOARD_HIDDEN_REPOS_KEY, JSON.stringify(repos));
	} catch {
		// localStorage unavailable — filter state simply won't persist.
	}
}

const SIDEBAR_KEY = "scratch.sidebar";
export const SIDEBAR_WIDTH = { min: 200, default: 240, max: 360 };

interface SidebarPrefs {
	docked: boolean;
	width: number;
}

function loadSidebarPrefs(): SidebarPrefs {
	const defaults = { docked: true, width: SIDEBAR_WIDTH.default };
	try {
		return { ...defaults, ...JSON.parse(localStorage.getItem(SIDEBAR_KEY) ?? "{}") };
	} catch {
		return defaults;
	}
}

function persistSidebarPrefs(prefs: SidebarPrefs) {
	try {
		localStorage.setItem(SIDEBAR_KEY, JSON.stringify(prefs));
	} catch {
		// localStorage unavailable — the layout simply won't persist.
	}
}

/** From this width the sidebar docks beside the note instead of covering it. */
const wideWindow = window.matchMedia("(min-width: 640px)");

const AUTOSAVE_DELAY_MS = 800;
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
// Saves run one after another, so an older one never lands on top of a newer one.
let saveQueue: Promise<void> = Promise.resolve();
// Only the latest open request may set the active note.
let openRequest = 0;
let syncInFlight = false;
// Turns the editor's document into markdown. Too slow to run on every keystroke.
let readEditor: (() => string) | null = null;

interface AppState {
	ready: boolean;
	config: AppConfig | null;
	notes: NoteMeta[];
	activeId: string | null;
	active: Note | null;
	/** The active note has edits that are not on disk yet. */
	dirty: boolean;
	/** Goes up when the active note's text changes from outside the editor. */
	activeRevision: number;
	/** The last deleted note, kept so the delete can be undone. */
	deleted: Note | null;
	prGroups: PrGroup[];
	prsLoading: boolean;
	sync: SyncStatus;
	theme: Theme;
	view: View;
	board: BoardState;
	boardHiddenRepos: string[];
	settingsOpen: boolean;
	wide: boolean;
	sidebar: SidebarPrefs;
	/** The sidebar is open on top of the note, in a narrow window. */
	sidebarOverlay: boolean;

	bootstrap: () => Promise<void>;
	applyTheme: (t: Theme) => void;
	setView: (v: View) => void;
	setSettingsOpen: (open: boolean) => void;
	toggleSidebar: () => void;
	closeSidebarOverlay: () => void;
	setSidebarWidth: (width: number) => void;
	persistView: (v: View) => Promise<void>;
	setBoardHiddenRepos: (repos: string[]) => void;
	persistToolbarCollapsed: (collapsed: boolean) => Promise<void>;

	refreshNotes: () => Promise<void>;
	selectNote: (id: string) => Promise<void>;
	createNote: () => Promise<void>;
	updateActive: (partial: Partial<Note>) => void;
	/** Note that the editor changed; `read` gives its markdown when it is needed. */
	editorChanged: (read: () => string) => void;
	/** Bring `active.content` up to date with the editor. */
	flushEditor: () => void;
	saveActive: () => Promise<void>;
	deleteNote: (id: string) => Promise<void>;
	undoDelete: () => Promise<void>;
	dismissDeleted: () => void;
	setPinned: (ids: string[]) => Promise<void>;
	togglePin: (id: string) => Promise<void>;

	loadPrs: () => Promise<void>;
	refreshPrs: () => Promise<void>;
	loadBoard: () => Promise<void>;
	saveBoard: (board: BoardState) => Promise<void>;
	toggleOrgHidden: (org: string) => Promise<void>;
	toggleOrgFavorite: (org: string) => Promise<void>;
	toggleRepoHidden: (repo: string) => Promise<void>;
	refreshSyncStatus: () => Promise<void>;
	syncNow: () => Promise<void>;
	saveConfig: (cfg: AppConfig) => Promise<void>;
}

function scheduleAutosave() {
	clearTimeout(autosaveTimer);
	autosaveTimer = setTimeout(() => void useAppStore.getState().saveActive(), AUTOSAVE_DELAY_MS);
}

function systemPrefersDark(): boolean {
	return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

export const useAppStore = create<AppState>((set, get) => ({
	ready: false,
	config: null,
	notes: [],
	activeId: null,
	active: null,
	dirty: false,
	activeRevision: 0,
	deleted: null,
	prGroups: [],
	prsLoading: false,
	sync: { syncing: false, lastSyncedAt: null, lastError: null, remoteConfigured: false },
	theme: "system",
	view: "notes",
	board: { columns: [], cards: {} },
	boardHiddenRepos: [],
	settingsOpen: false,
	wide: wideWindow.matches,
	sidebar: loadSidebarPrefs(),
	sidebarOverlay: false,

	bootstrap: async () => {
		applyPlatformClass();
		// Render the shell immediately; hydrate in the background so slow
		// loads (PR search + check-runs) never block first paint.
		const [config] = await Promise.all([api.getConfig(), loadSymbols()]);
		const hiddenRepos = loadBoardHiddenRepos();
		set({ config, ready: true, boardHiddenRepos: hiddenRepos });
		get().applyTheme(config.theme as Theme);
		set({ view: (config.viewMode as View) || "notes" });
		void get()
			.refreshNotes()
			.then(() => get().refreshSyncStatus())
			.then(() => get().syncNow());
		void get().loadPrs();
		void get().loadBoard();
	},

	applyTheme: (t) => {
		set({ theme: t });
		const dark = t === "dark" || (t === "system" && systemPrefersDark());
		document.documentElement.classList.toggle("dark", dark);
	},

	setSettingsOpen: (open) => set({ settingsOpen: open }),
	toggleSidebar: () => {
		const { wide, sidebar, sidebarOverlay } = get();
		if (!wide) {
			set({ sidebarOverlay: !sidebarOverlay });
			return;
		}
		const next = { ...sidebar, docked: !sidebar.docked };
		persistSidebarPrefs(next);
		set({ sidebar: next });
	},
	closeSidebarOverlay: () => set({ sidebarOverlay: false }),
	setSidebarWidth: (width) => {
		const { min, max } = SIDEBAR_WIDTH;
		const next = { ...get().sidebar, width: Math.min(max, Math.max(min, width)) };
		persistSidebarPrefs(next);
		set({ sidebar: next });
	},
	setView: (v) => set({ view: v }),

	persistView: async (v) => {
		const cfg = get().config;
		if (!cfg) return;
		set({ view: v });
		await api.saveConfig({ ...cfg, viewMode: v });
		set({ config: { ...cfg, viewMode: v } });
	},

	persistToolbarCollapsed: async (collapsed) => {
		const cfg = get().config;
		if (!cfg) return;
		await api.saveConfig({ ...cfg, toolbarCollapsed: collapsed });
		set({ config: { ...cfg, toolbarCollapsed: collapsed } });
	},

	setBoardHiddenRepos: (repos) => {
		persistBoardHiddenRepos(repos);
		set({ boardHiddenRepos: repos });
	},

	refreshNotes: async () => {
		const notes = await api.listNotes();
		set({ notes });
		const { activeId, dirty } = get();
		// Unsaved edits outlive a delete from another machine: saving restores the note.
		if (activeId && !dirty && !notes.some((n) => n.id === activeId)) {
			set({ activeId: null, active: null });
		}
	},

	selectNote: async (id) => {
		const request = ++openRequest;
		set({ view: "notes", sidebarOverlay: false });
		if (id === get().activeId) return;
		await get().saveActive();
		const note = await api.getNote(id);
		if (request === openRequest) set({ activeId: id, active: note });
	},

	createNote: async () => {
		const request = ++openRequest;
		set({ view: "notes", sidebarOverlay: false });
		await get().saveActive();
		const note = await api.createNote();
		await get().refreshNotes();
		if (request === openRequest) set({ activeId: note.id, active: note });
	},

	updateActive: (partial) => {
		const { active } = get();
		if (!active) return;
		set({ active: { ...active, ...partial }, dirty: true });
		scheduleAutosave();
	},

	editorChanged: (read) => {
		readEditor = read;
		if (!get().dirty) set({ dirty: true });
		scheduleAutosave();
	},

	flushEditor: () => {
		const { active } = get();
		if (!readEditor || !active) return;
		const content = readEditor();
		readEditor = null;
		set({ active: { ...active, content } });
	},

	saveActive: () => {
		clearTimeout(autosaveTimer);
		const save = async () => {
			get().flushEditor();
			const { active, dirty } = get();
			if (!active || !dirty) return;
			const next = { ...active, updatedAt: Math.floor(Date.now() / 1000) };
			// Clean before the write, so typing during it marks the note dirty again.
			set({ active: next, dirty: false });
			try {
				await api.saveNote(next);
			} catch (e) {
				if (get().activeId === next.id) set({ dirty: true });
				throw e;
			}
			await get().refreshNotes();
		};
		// A failed save already reached its own caller; it must not block the next.
		saveQueue = saveQueue.catch(() => undefined).then(save);
		return saveQueue;
	},

	deleteNote: async (id) => {
		if (get().activeId === id) {
			await get().saveActive();
			openRequest++;
			set({ activeId: null, active: null });
		}
		const note = await api.getNote(id);
		await api.deleteNote(id);
		set({ deleted: note });
		await get().refreshNotes();
	},

	undoDelete: async () => {
		const { deleted } = get();
		if (!deleted) return;
		await api.saveNote(deleted);
		set({ deleted: null });
		await get().refreshNotes();
		await get().selectNote(deleted.id);
	},

	dismissDeleted: () => set({ deleted: null }),

	setPinned: async (ids) => {
		// Optimistic: a dropped note stays where it was dropped.
		set({
			notes: get().notes.map((n) => {
				const index = ids.indexOf(n.id);
				return { ...n, pinned: index >= 0, pinOrder: index >= 0 ? index : null };
			}),
		});
		try {
			await api.setPinnedNotes(ids);
		} finally {
			await get().refreshNotes();
		}
	},

	togglePin: async (id) => {
		const pinned = splitPinned(get().notes).pinned.map((n) => n.id);
		await get().setPinned(pinned.includes(id) ? pinned.filter((p) => p !== id) : [id, ...pinned]);
	},

	loadPrs: async () => {
		set({ prsLoading: true });
		try {
			const prGroups = await api.searchPrs(false);
			set({ prGroups, prsLoading: false });
		} catch (e) {
			set({ prsLoading: false });
			throw e;
		}
	},

	refreshPrs: async () => {
		set({ prsLoading: true });
		try {
			const prGroups = await api.searchPrs(true);
			set({ prGroups, prsLoading: false });
		} catch (e) {
			set({ prsLoading: false });
			throw e;
		}
	},

	loadBoard: async () => {
		const board = await api.getBoard();
		set({ board });
	},

	saveBoard: async (board) => {
		// Optimistic, so a sync that lands during the save cannot undo a drop.
		set({ board });
		await api.saveBoard(board);
	},

	toggleOrgHidden: async (org) => {
		const cfg = get().config;
		if (!cfg) return;
		const hiddenOrgs = cfg.hiddenOrgs.includes(org)
			? cfg.hiddenOrgs.filter((o) => o !== org)
			: [...cfg.hiddenOrgs, org];
		const next = { ...cfg, hiddenOrgs };
		// Optimistic: flip the switch immediately, persist in the background.
		set({ config: next });
		try {
			await api.saveConfig(next);
		} catch (e) {
			// Revert on failure so the UI never lies about the saved state.
			set({ config: cfg });
			throw e;
		}
	},

	toggleOrgFavorite: async (org) => {
		const cfg = get().config;
		if (!cfg) return;
		const favoriteOrgs = cfg.favoriteOrgs.includes(org)
			? cfg.favoriteOrgs.filter((o) => o !== org)
			: [...cfg.favoriteOrgs, org];
		const next = { ...cfg, favoriteOrgs };
		// Optimistic: flip the switch immediately, persist in the background.
		set({ config: next });
		try {
			await api.saveConfig(next);
		} catch (e) {
			// Revert on failure so the UI never lies about the saved state.
			set({ config: cfg });
			throw e;
		}
	},

	toggleRepoHidden: async (repo) => {
		const cfg = get().config;
		if (!cfg) return;
		const hiddenRepos = cfg.hiddenRepos.includes(repo)
			? cfg.hiddenRepos.filter((r) => r !== repo)
			: [...cfg.hiddenRepos, repo];
		const next = { ...cfg, hiddenRepos };
		// Optimistic: flip the switch immediately, persist in the background.
		set({ config: next });
		try {
			await api.saveConfig(next);
		} catch (e) {
			// Revert on failure so the UI never lies about the saved state.
			set({ config: cfg });
			throw e;
		}
	},

	refreshSyncStatus: async () => {
		const sync = await api.syncStatus();
		set({ sync });
	},

	syncNow: async () => {
		if (syncInFlight) return;
		syncInFlight = true;
		set({ sync: { ...get().sync, syncing: true } });
		try {
			await get().saveActive();
			set({ sync: { ...(await api.syncNow()), syncing: false } });
		} catch (e) {
			// The indicator shows it and retries; a dropped network is not a crash.
			set({ sync: { ...get().sync, syncing: false, lastError: String(e) } });
		} finally {
			syncInFlight = false;
		}

		// The sync may have rewritten files the UI has open.
		await get().refreshNotes();
		const { activeId } = get();
		if (activeId) {
			const note = await api.getNote(activeId);
			const { active, dirty, activeRevision } = get();
			if (active?.id === note.id && !dirty) {
				// Reading a note file drops leading blank lines; that is not a change.
				const changed = active.content.trimStart() !== note.content;
				set({ active: note, activeRevision: activeRevision + Number(changed) });
			}
		}
		const board = await api.getBoard();
		if (JSON.stringify(board) !== JSON.stringify(get().board)) set({ board });
	},

	saveConfig: async (cfg) => {
		await api.saveConfig(cfg);
		set({ config: cfg });
		get().applyTheme(cfg.theme as Theme);
		await get().refreshNotes();
	},
}));

export function bindThemeListener() {
	window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
		const { theme } = useAppStore.getState();
		useAppStore.getState().applyTheme(theme);
	});
}

export function bindWideListener() {
	wideWindow.addEventListener("change", (e) =>
		useAppStore.setState({ wide: e.matches, sidebarOverlay: false }),
	);
}
