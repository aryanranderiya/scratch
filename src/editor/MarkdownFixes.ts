import { Extension } from "@tiptap/core";
import type MarkdownIt from "markdown-it";

const patched = new WeakSet<MarkdownIt>();
const EMPTY_TASK = /^\[[ xX]\]$/;

/** Repairs two faults in how tiptap-markdown reads task lists. */
export const MarkdownFixes = Extension.create({
	name: "markdownFixes",
	// Set up before the task list extension registers its plugin.
	priority: 1000,

	addStorage() {
		return { markdown: { parse: { setup: patchParser } } };
	},
});

function patchParser(md: MarkdownIt) {
	if (patched.has(md)) return;
	patched.add(md);

	// It re-adds its plugins for every note it opens, and each copy runs from then on.
	const added = new Set<unknown>();
	const use = md.use.bind(md) as (plugin: unknown, ...options: unknown[]) => MarkdownIt;
	md.use = (plugin: unknown, ...options: unknown[]) => {
		if (added.has(plugin)) return md;
		added.add(plugin);
		return use(plugin, ...options);
	};

	// A checkbox without text yet must reload as a checkbox, not as "[ ]".
	md.core.ruler.before("inline", "empty-task-items", ({ tokens }) => {
		tokens.forEach((token, i) => {
			const inListItem = tokens[i - 2]?.type === "list_item_open";
			if (inListItem && token.type === "inline" && EMPTY_TASK.test(token.content)) {
				token.content += " ";
			}
		});
	});
}
