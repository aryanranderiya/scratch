import { Extension } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import TextAlign from "@tiptap/extension-text-align";
import Underline from "@tiptap/extension-underline";
import { EditorState } from "@tiptap/pm/state";
import {
	EditorContent,
	type Editor as TiptapEditor,
	mergeAttributes,
	useEditor,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useEffect, useRef } from "react";
import { Markdown } from "tiptap-markdown";
import appIcon from "../assets/icon.png";
import { Icon } from "../components/ui/Icon";
import { api } from "../lib/api";
import { useAppStore } from "../store";
import { MarkdownFixes } from "./MarkdownFixes";
import { PrMention } from "./PrMention";
import { SlashCommand } from "./SlashCommand";
import { Toolbar } from "./Toolbar";

// ProseMirror binds select-all to Mod-a (Cmd on macOS), leaving Ctrl+A unbound.
// Map Control-a to the same command so Ctrl+A selects the whole note too.
export const ControlSelectAll = Extension.create({
	name: "controlSelectAll",

	addKeyboardShortcuts() {
		return {
			"Control-a": ({ editor }) => {
				editor.commands.selectAll();
				return true;
			},
		};
	},
});

/** Handle pasting image files: save to the vault and insert into the editor. */
async function handleImagePaste(file: File, editor: TiptapEditor | null) {
	if (!file.type.startsWith("image/")) return;
	try {
		const buf = new Uint8Array(await file.arrayBuffer());
		const ext = file.type.split("/")[1] ?? "png";
		const relPath = await api.saveImage(Array.from(buf), ext);
		editor?.chain().focus().setImage({ src: relPath, alt: file.name }).run();
	} catch (e) {
		console.error("failed to save pasted image", e);
	}
}

export function Editor() {
	const activeId = useAppStore((s) => s.activeId);
	const editorChanged = useAppStore((s) => s.editorChanged);
	const flushEditor = useAppStore((s) => s.flushEditor);
	const revision = useAppStore((s) => s.activeRevision);
	const createNote = useAppStore((s) => s.createNote);
	const collapsed = useAppStore((s) => s.config?.toolbarCollapsed ?? false);
	const loaded = useRef<{ id: string; revision: number } | null>(null);
	const editorRef = useRef<TiptapEditor | null>(null);

	const editor = useEditor({
		extensions: [
			StarterKit.configure({
				heading: { levels: [1, 2, 3] },
			}),
			Underline,
			TaskList,
			TaskItem.configure({ nested: true }),
			Link.configure({
				openOnClick: false,
				autolink: true,
				HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" },
			}),
			TextAlign.configure({
				types: ["heading", "paragraph"],
			}),
			Image.extend({
				renderHTML({ HTMLAttributes }) {
					const { src, ...rest } = HTMLAttributes;
					return [
						"img",
						mergeAttributes(this.options.HTMLAttributes, {
							...rest,
							// Fixed host so uri.path() keeps the scratch-assets/ prefix
							// (scratch-asset://scratch-assets/x.png would parse the
							// directory as the host and 404).
							src: `scratch-asset://vault/${src}`,
						}),
					];
				},
			}).configure({
				inline: false,
				allowBase64: false,
				HTMLAttributes: {
					class: "scratch-image",
				},
			}),
			Placeholder.configure({
				placeholder: "Type / for commands, or @ to link a pull request…",
			}),
			PrMention,
			SlashCommand,
			ControlSelectAll,
			MarkdownFixes,
			Markdown.configure({
				html: false,
				tightLists: true,
			}),
		],
		content: "",
		autofocus: false,
		immediatelyRender: false,
		editorProps: {
			attributes: {
				class: "tiptap min-h-full px-5 py-4 focus:outline-none",
			},
			handlePaste: (_view, event) => {
				const items = event.clipboardData?.items;
				if (!items) return false;
				for (const item of Array.from(items)) {
					const file = item.getAsFile();
					if (file?.type.startsWith("image/")) {
						event.preventDefault();
						void handleImagePaste(file, editorRef.current);
						return true;
					}
				}
				return false;
			},
		},
		onUpdate: ({ editor }) => {
			const { markdown } = editor.storage as unknown as {
				markdown: { getMarkdown: () => string };
			};
			editorChanged(() => markdown.getMarkdown());
		},
	});

	useEffect(() => {
		if (!editor) return;
		editorRef.current = editor;
	}, [editor]);

	useEffect(() => {
		const { active } = useAppStore.getState();
		if (!editor || !active || active.id !== activeId) return;
		const previous = loaded.current;
		if (previous?.id === activeId && previous.revision === revision) return;
		loaded.current = { id: activeId, revision };
		const { from, to } = editor.state.selection;
		// Loading is not an edit: it must not autosave.
		editor.commands.setContent(active.content, { emitUpdate: false });
		// A fresh state drops the undo history, so undo cannot bring another note's text here.
		const { doc, plugins } = editor.state;
		editor.view.updateState(EditorState.create({ doc, plugins }));
		if (previous?.id !== activeId) {
			editor.commands.focus("end");
		} else {
			// The same note, updated by a sync: leave the caret where it was.
			editor.commands.setTextSelection({ from, to });
		}
	}, [activeId, revision, editor]);

	// The editor goes away with the notes view; take its last edits first.
	useEffect(() => flushEditor, [flushEditor]);

	// When the settings modal closes, hand focus back to the editor so typing
	// resumes naturally instead of landing on a removed DOM node.
	const settingsOpen = useAppStore((s) => s.settingsOpen);
	const prevSettingsOpen = useRef(settingsOpen);
	useEffect(() => {
		if (prevSettingsOpen.current && !settingsOpen && activeId) {
			editor?.commands.focus();
		}
		prevSettingsOpen.current = settingsOpen;
	}, [settingsOpen, editor, activeId]);

	return (
		<div className="flex h-full flex-col">
			{!collapsed && (
				<div className="flex h-9 shrink-0 items-center border-b border-[var(--separator)] px-2">
					<Toolbar editor={editor} />
				</div>
			)}
			{activeId ? (
				<div className="flex-1 overflow-y-auto">
					<EditorContent editor={editor} className="h-full" />
				</div>
			) : (
				<div className="flex flex-1 flex-col items-center justify-center gap-4">
					<button
						type="button"
						title="New note"
						onClick={() => void createNote()}
						className="flex flex-col items-center gap-3 rounded-2xl p-4 transition-colors hover:bg-[color-mix(in_oklab,var(--ink)_5%,transparent)]"
					>
						<img
							src={appIcon}
							alt="Scratch"
							className="h-12 w-12 rounded-[14px] opacity-70"
							draggable={false}
						/>
						<p className="text-[13px] text-tertiary">No note selected</p>
					</button>
					<button
						type="button"
						title="New note"
						onClick={() => void createNote()}
						className="flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] active:opacity-90"
					>
						<Icon name="plus" className="h-4 w-4" />
						New note
					</button>
				</div>
			)}
		</div>
	);
}
