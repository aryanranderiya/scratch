import { type Page, expect, test } from "@playwright/test";
import { tauriMockInitScript } from "./mockTauri";

const card = (n: number) =>
	`[@theexperiencecompany/gaia#${n}](https://github.com/theexperiencecompany/gaia/pull/${n})`;

async function openNote(page: Page, content: string) {
	await page.setViewportSize({ width: 900, height: 700 });
	await page.addInitScript((c) => {
		const at = Math.floor(Date.now() / 1000);
		const base = { updatedAt: at, createdAt: at, pinned: false, pinOrder: null };
		localStorage.setItem(
			"scratch-mock-notes",
			JSON.stringify([
				{ ...base, id: "a", title: "a", content: c },
				{ ...base, id: "b", title: "b", content: "other" },
			]),
		);
	}, content);
	await page.addInitScript(tauriMockInitScript);
	await page.goto("/");
	await page.locator("[data-note-row][title='a']").click();
	await expect(page.locator(".tiptap")).toBeFocused();
}

const saved = (page: Page) =>
	page.evaluate(() => (window as any).__store.notes.find((n: any) => n.id === "a").content);

test("moving the caret onto PR cards always shows where it is", async ({ page }) => {
	await openNote(page, `top\n\n${card(897)}\n\n${card(894)}\n\nbottom`);
	const cards = page.locator(".pr-mention-view");
	await page.getByText("top", { exact: true }).click();

	await page.keyboard.press("ArrowDown");
	await expect(cards.first()).toHaveClass(/is-selected/);
	await page.keyboard.press("ArrowDown");
	const caret = page.locator(".ProseMirror-gapcursor");
	await expect(caret).toHaveCSS("display", "block");
	const line = await caret.evaluate((el) => {
		const { width, borderTopColor } = getComputedStyle(el, "::after");
		return { width: Number.parseFloat(width), borderTopColor };
	});
	expect(line.width).toBeGreaterThan(100);
	expect(line.borderTopColor).toBe("rgb(10, 132, 255)");
	await page.keyboard.press("ArrowDown");
	await expect(cards.nth(1)).toHaveClass(/is-selected/);
	await page.keyboard.press("ArrowDown");
	await expect(page.locator(".is-selected")).toHaveCount(0);
});

test("select all marks the PR cards too", async ({ page }) => {
	await openNote(page, `top\n\n${card(897)}\n\nbottom`);
	await page.keyboard.press("ControlOrMeta+a");
	await expect(page.locator(".pr-mention-view.is-selected")).toHaveCount(1);
});

test("clicking the empty space under a note puts the caret in it", async ({ page }) => {
	await openNote(page, "one line");
	await page.getByRole("searchbox").click();
	const editor = page.locator(".tiptap");
	await expect(editor).not.toBeFocused();
	await page.mouse.click(600, 680);
	await expect(editor).toBeFocused();
	await page.keyboard.type("!");
	await expect(editor).toHaveText("one line!");
});

test("an empty checkbox is still a checkbox after reopening the note", async ({ page }) => {
	await openNote(page, "- [ ] first\n- [ ] \n- [x] done");
	const boxes = page.locator(".tiptap input[type='checkbox']");
	await expect(boxes).toHaveCount(3);
	await page.locator("[data-note-row][title='b']").click();
	await expect(page.locator(".tiptap")).toHaveText("other");
	await page.locator("[data-note-row][title='a']").click();
	await expect(boxes).toHaveCount(3);
	await expect(page.locator(".tiptap")).not.toContainText("[ ]");
});

test("a sync that changes the open note leaves the caret in place", async ({ page }) => {
	await openNote(page, "hello world");
	for (let i = 0; i < " world".length; i++) await page.keyboard.press("ArrowLeft");
	await page.evaluate(() => {
		(window as any).__store.onSync = (s: any) => {
			s.notes[0].content = "hello world\n\nfrom elsewhere";
		};
	});
	await page.getByRole("button", { name: /click to sync now/ }).click();
	await expect(page.locator(".tiptap")).toContainText("from elsewhere");
	await page.locator(".tiptap").evaluate((el: HTMLElement) => el.focus());
	await page.keyboard.type("!");
	await expect(page.locator(".tiptap")).toContainText("hello! world");
});

test("the toolbar follows the caret", async ({ page }) => {
	await openNote(page, "plain\n\n**strong**");
	const bold = page.getByRole("button", { name: "Bold", exact: true });
	await page.locator(".tiptap").getByText("strong").click();
	await expect(bold).toHaveClass(/accent-soft/);
	await page.locator(".tiptap").getByText("plain").click();
	await expect(bold).not.toHaveClass(/accent-soft/);
});

test("leaving for the board right after typing keeps the text", async ({ page }) => {
	await openNote(page, "start");
	await page.keyboard.type(" and more");
	await page.getByTitle("Kanban", { exact: true }).click();
	await expect.poll(() => saved(page)).toBe("start and more");
	await page.getByTitle("Scratchpad", { exact: true }).click();
	await expect(page.locator(".tiptap")).toHaveText("start and more");
});
