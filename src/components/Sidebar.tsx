import {
	type KeyboardEvent,
	type PointerEvent as ReactPointerEvent,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { splitPinned } from "../lib/notes";
import { cn } from "../lib/utils";
import { SIDEBAR_WIDTH, useAppStore } from "../store";
import { NoteList } from "./NoteList";
import { SidebarToggle, useSidebarOpen } from "./SidebarToggle";
import { Icon } from "./ui/Icon";
import { Input } from "./ui/Input";

const RESIZE_STEP = 16;

/** Move focus through the search field and the note rows with the arrow keys. */
function moveFocus(e: KeyboardEvent<HTMLElement>) {
	if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
	const stops = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("input, [data-note-row]"));
	const next = stops.indexOf(document.activeElement as HTMLElement);
	if (next < 0) return;
	e.preventDefault();
	stops[next + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
}

export function Sidebar() {
	const open = useSidebarOpen();
	const wide = useAppStore((s) => s.wide);
	const width = useAppStore((s) => s.sidebar.width);
	const closeOverlay = useAppStore((s) => s.closeSidebarOverlay);
	const notes = useAppStore((s) => s.notes);
	const selectNote = useAppStore((s) => s.selectNote);
	const [query, setQuery] = useState("");
	const [resizing, setResizing] = useState(false);
	const searchRef = useRef<HTMLInputElement>(null);

	const overlayOpen = open && !wide;
	useEffect(() => {
		if (overlayOpen) searchRef.current?.focus();
		else setQuery("");
	}, [overlayOpen]);

	const q = query.trim().toLowerCase();
	const { pinned, rest } = useMemo(
		() =>
			splitPinned(
				notes.filter(
					(n) => n.title.toLowerCase().includes(q) || n.excerpt.toLowerCase().includes(q),
				),
			),
		[notes, q],
	);

	const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
		if (e.key === "Escape") {
			if (query) setQuery("");
			else if (!wide) closeOverlay();
			return;
		}
		if (e.key === "Enter" && q && e.target === searchRef.current) {
			const first = pinned[0] ?? rest[0];
			if (first) void selectNote(first.id);
			return;
		}
		moveFocus(e);
	};

	return (
		<>
			{!wide && (
				<div
					aria-hidden
					onMouseDown={closeOverlay}
					className={cn(
						"fixed inset-0 z-30 bg-black/20 transition-opacity duration-200",
						!open && "pointer-events-none opacity-0",
					)}
				/>
			)}
			<div
				className={cn(
					"shrink-0 overflow-hidden",
					wide ? "relative" : "fixed inset-y-0 left-0 z-30",
					!resizing && "transition-[width] duration-200 ease-out",
					!wide && open && "shadow-3",
				)}
				style={{ width: open ? width : 0 }}
			>
				<aside
					aria-label="Notes"
					onKeyDown={onKeyDown}
					className={cn(
						"absolute inset-y-0 right-0 flex flex-col border-r border-[var(--separator)] bg-[var(--sidebar)]",
						// Closed means gone for the keyboard and for anything reading the page too.
						!open && "invisible transition-[visibility] duration-200",
					)}
					style={{ width }}
				>
					<div
						data-tauri-drag-region
						className="drag-header-pad flex h-11 shrink-0 items-center justify-end px-2"
					>
						<SidebarToggle />
					</div>

					<div className="relative shrink-0 px-2 pb-2">
						<Icon
							name="search"
							className="pointer-events-none absolute left-4.5 top-2 h-3.5 w-3.5 text-secondary"
						/>
						<Input
							ref={searchRef}
							type="search"
							aria-label="Search notes"
							value={query}
							onChange={(e) => setQuery(e.currentTarget.value)}
							placeholder="Search"
							className="h-7.5 bg-[color-mix(in_oklab,var(--ink)_6%,transparent)] pl-8 text-[12px] placeholder:text-[var(--ink-secondary)]"
						/>
					</div>

					<NoteList pinned={pinned} rest={rest} query={query.trim()} />
				</aside>
				{wide && open && <ResizeHandle width={width} onResizing={setResizing} />}
			</div>
		</>
	);
}

interface ResizeHandleProps {
	width: number;
	onResizing: (resizing: boolean) => void;
}

function ResizeHandle({ width, onResizing }: ResizeHandleProps) {
	const setWidth = useAppStore((s) => s.setSidebarWidth);
	const start = useRef<{ x: number; width: number } | null>(null);

	const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
		e.preventDefault();
		e.currentTarget.setPointerCapture(e.pointerId);
		start.current = { x: e.clientX, width };
		onResizing(true);
	};
	const stop = () => {
		start.current = null;
		onResizing(false);
	};

	return (
		<div
			role="separator"
			tabIndex={0}
			aria-label="Resize sidebar"
			aria-orientation="vertical"
			aria-valuenow={width}
			aria-valuemin={SIDEBAR_WIDTH.min}
			aria-valuemax={SIDEBAR_WIDTH.max}
			onPointerDown={onPointerDown}
			onPointerMove={(e) => {
				if (start.current) setWidth(start.current.width + e.clientX - start.current.x);
			}}
			onLostPointerCapture={stop}
			onDoubleClick={() => setWidth(SIDEBAR_WIDTH.default)}
			onKeyDown={(e) => {
				if (e.key === "ArrowLeft") setWidth(width - RESIZE_STEP);
				if (e.key === "ArrowRight") setWidth(width + RESIZE_STEP);
			}}
			className="absolute inset-y-0 right-0 z-10 w-1.5 cursor-col-resize outline-none transition-colors hover:bg-[var(--accent-soft)] focus-visible:bg-[var(--accent)] active:bg-[var(--accent)]"
		/>
	);
}
