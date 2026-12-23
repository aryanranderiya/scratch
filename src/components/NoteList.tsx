import {
	DndContext,
	type DragEndEvent,
	DragOverlay,
	PointerSensor,
	useDroppable,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	SortableContext,
	arrayMove,
	useSortable,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { type ReactNode, useState } from "react";
import { underPointer } from "../lib/dnd";
import { noteLabel } from "../lib/notes";
import type { NoteMeta } from "../lib/types";
import { cn, formatRelative } from "../lib/utils";
import { useAppStore } from "../store";
import { Icon } from "./ui/Icon";

const PINNED_ZONE = "zone:pinned";
const NOTES_ZONE = "zone:notes";

const collision = underPointer((id) => id === PINNED_ZONE || id === NOTES_ZONE);

// Unpinned notes sort by date, so rows there never make room for a drop.
const noShift = () => null;

interface NoteListProps {
	pinned: NoteMeta[];
	rest: NoteMeta[];
	query: string;
}

/** The notes, with drag to pin, unpin and reorder the pinned ones. */
export function NoteList({ pinned, rest, query }: NoteListProps) {
	const setPinned = useAppStore((s) => s.setPinned);
	const [dragged, setDragged] = useState<NoteMeta | null>(null);
	const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

	const pinnedIds = pinned.map((n) => n.id);
	const restIds = rest.map((n) => n.id);

	const onDragEnd = ({ active, over }: DragEndEvent) => {
		setDragged(null);
		if (!over || over.id === active.id) return;
		const id = String(active.id);
		const overId = String(over.id);
		const from = pinnedIds.indexOf(id);
		const toPinned = overId === PINNED_ZONE || pinnedIds.includes(overId);

		if (!toPinned) {
			if (from >= 0) void setPinned(pinnedIds.filter((p) => p !== id));
			return;
		}
		const overIndex = pinnedIds.indexOf(overId);
		if (from >= 0) {
			const to = overIndex < 0 ? pinnedIds.length - 1 : overIndex;
			if (from !== to) void setPinned(arrayMove(pinnedIds, from, to));
			return;
		}
		const next = [...pinnedIds];
		next.splice(overIndex < 0 ? next.length : overIndex, 0, id);
		void setPinned(next);
	};

	if (pinned.length + rest.length === 0) {
		return (
			<p className="px-4 py-8 text-center text-[12px] text-secondary">
				{query ? `No notes match “${query}”` : "No notes yet"}
			</p>
		);
	}

	const row = (note: NoteMeta) => (
		<NoteRow
			key={note.id}
			note={note}
			draggable={!query}
			showInsertLine={note.pinned && !!dragged && !dragged.pinned}
		/>
	);

	return (
		<DndContext
			collisionDetection={collision}
			sensors={sensors}
			onDragStart={({ active }) =>
				setDragged([...pinned, ...rest].find((n) => n.id === active.id) ?? null)
			}
			onDragEnd={onDragEnd}
			onDragCancel={() => setDragged(null)}
		>
			<div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 pb-3">
				{(pinned.length > 0 || dragged) && (
					<Section zone={PINNED_ZONE} label="Pinned">
						<SortableContext items={pinnedIds} strategy={verticalListSortingStrategy}>
							{pinned.map(row)}
						</SortableContext>
						{pinned.length === 0 && (
							<li className="rounded-lg border border-dashed border-[var(--ink-tertiary)] py-2 text-center text-[11px] text-secondary">
								Drop here to pin
							</li>
						)}
					</Section>
				)}
				<Section zone={NOTES_ZONE} label={pinned.length > 0 || dragged ? "Notes" : undefined}>
					<SortableContext items={restIds} strategy={noShift}>
						{rest.map(row)}
					</SortableContext>
				</Section>
			</div>
			<DragOverlay dropAnimation={null}>
				{dragged && (
					<div className="surface-raised truncate rounded-lg px-2.5 py-2 text-[13px] font-medium shadow-2">
						{noteLabel(dragged).title}
					</div>
				)}
			</DragOverlay>
		</DndContext>
	);
}

interface SectionProps {
	zone: string;
	label?: string;
	children: ReactNode;
}

function Section({ zone, label, children }: SectionProps) {
	const { setNodeRef } = useDroppable({ id: zone });
	return (
		<section ref={setNodeRef} aria-label={label ?? "Notes"} className="pb-2">
			{label && (
				<h2 className="px-2.5 pb-1 pt-1 text-[11px] font-medium text-secondary">{label}</h2>
			)}
			<ul className="space-y-px">{children}</ul>
		</section>
	);
}

interface NoteRowProps {
	note: NoteMeta;
	draggable: boolean;
	showInsertLine: boolean;
}

function NoteRow({ note, draggable, showInsertLine }: NoteRowProps) {
	const active = useAppStore((s) => s.activeId === note.id);
	const selectNote = useAppStore((s) => s.selectNote);
	const togglePin = useAppStore((s) => s.togglePin);
	const deleteNote = useAppStore((s) => s.deleteNote);
	const { listeners, setNodeRef, transform, transition, isDragging, isOver } = useSortable({
		id: note.id,
		disabled: !draggable,
	});
	const { title, preview } = noteLabel(note);
	const pinLabel = note.pinned ? "Unpin" : "Pin";

	return (
		<li
			ref={setNodeRef}
			{...listeners}
			style={{ transform: CSS.Translate.toString(transform), transition }}
			className={cn(
				"group relative rounded-lg transition-colors",
				active
					? "bg-[color-mix(in_oklab,var(--ink)_10%,transparent)]"
					: "hover:bg-[color-mix(in_oklab,var(--ink)_5%,transparent)]",
				isDragging && "opacity-40",
				isOver &&
					showInsertLine &&
					"before:absolute before:inset-x-1 before:-top-px before:h-0.5 before:rounded-full before:bg-[var(--accent)]",
			)}
		>
			<button
				type="button"
				data-note-row
				title={title}
				aria-current={active ? "page" : undefined}
				onClick={() => void selectNote(note.id)}
				className="block w-full rounded-lg px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)]"
			>
				<span className="block truncate text-[13px] font-medium group-focus-within:pr-12 group-hover:pr-12">
					{title}
				</span>
				<span className="block truncate text-[11px] text-secondary">
					{formatRelative(note.updatedAt)}
					{preview && <span className="ml-1.5">{preview}</span>}
				</span>
			</button>
			<div className="absolute right-1.5 top-1.5 flex opacity-0 transition-opacity focus-within:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100">
				<RowAction
					label={`${pinLabel} ${title}`}
					hint={pinLabel}
					onClick={() => togglePin(note.id)}
				>
					<Icon
						name={note.pinned ? "pin-fill" : "pin"}
						className={cn("h-3.5 w-3.5", note.pinned && "text-[var(--accent)]")}
					/>
				</RowAction>
				<RowAction label={`Delete ${title}`} hint="Delete" onClick={() => deleteNote(note.id)}>
					<Icon name="trash" className="h-3.5 w-3.5" />
				</RowAction>
			</div>
		</li>
	);
}

interface RowActionProps {
	label: string;
	hint: string;
	onClick: () => Promise<void>;
	children: ReactNode;
}

function RowAction({ label, hint, onClick, children }: RowActionProps) {
	return (
		<button
			type="button"
			title={hint}
			aria-label={label}
			onPointerDown={(e) => e.stopPropagation()}
			onClick={() => void onClick()}
			className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[color-mix(in_oklab,var(--ink)_10%,transparent)] hover:text-[var(--ink)]"
		>
			{children}
		</button>
	);
}
