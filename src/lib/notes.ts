import type { NoteMeta } from "./types";

const UNTITLED = "Untitled";

/** Pinned notes in the user's order, then the rest with the newest first. */
export function splitPinned(notes: NoteMeta[]) {
	const newestFirst = [...notes].sort((a, b) => b.updatedAt - a.updatedAt);
	const order = (n: NoteMeta) => n.pinOrder ?? Number.MAX_SAFE_INTEGER;
	return {
		pinned: newestFirst.filter((n) => n.pinned).sort((a, b) => order(a) - order(b)),
		rest: newestFirst.filter((n) => !n.pinned),
	};
}

/** What a note is called in a list: an untitled one goes by its first words. */
export function noteLabel(note: Pick<NoteMeta, "title" | "excerpt">) {
	const title = note.title.trim();
	if (title && title !== UNTITLED) return { title, preview: note.excerpt };
	return { title: note.excerpt || UNTITLED, preview: "" };
}
