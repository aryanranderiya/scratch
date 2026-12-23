import { useEffect } from "react";
import { noteLabel } from "../lib/notes";
import { useAppStore } from "../store";

const VISIBLE_MS = 6000;

export function UndoDelete() {
	const deleted = useAppStore((s) => s.deleted);
	const undoDelete = useAppStore((s) => s.undoDelete);
	const dismissDeleted = useAppStore((s) => s.dismissDeleted);

	useEffect(() => {
		if (!deleted) return;
		const timer = setTimeout(dismissDeleted, VISIBLE_MS);
		return () => clearTimeout(timer);
	}, [deleted, dismissDeleted]);

	if (!deleted) return null;

	return (
		<output className="surface-raised fixed bottom-4 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-xl py-2 pl-3.5 pr-2 text-[12px] shadow-3">
			<span className="truncate">
				Deleted “{noteLabel({ title: deleted.title, excerpt: "" }).title}”
			</span>
			<button
				type="button"
				onClick={() => void undoDelete()}
				className="shrink-0 rounded-md px-2 py-1 font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]"
			>
				Undo
			</button>
		</output>
	);
}
