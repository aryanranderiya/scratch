import { type CollisionDetection, pointerWithin } from "@dnd-kit/core";

/** Drop on what is under the pointer: an item if there is one, else its container. */
export function underPointer(isContainer: (id: string) => boolean): CollisionDetection {
	return (args) => {
		const hits = pointerWithin(args);
		const items = hits.filter((h) => !isContainer(String(h.id)));
		return items.length > 0 ? items : hits;
	};
}
