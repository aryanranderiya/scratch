import { type Locator, type Page, expect, test } from "@playwright/test";
import { tauriMockInitScript } from "./mockTauri";

const WIDE = { width: 900, height: 640 };
const NARROW = { width: 420, height: 520 };

interface MockNote {
	id: string;
	title: string;
	content: string;
	updatedAt: number;
	pinned: boolean;
	pinOrder: number | null;
}

function note(id: string, age: number, pinOrder: number | null = null) {
	const at = Math.floor(Date.now() / 1000) - age;
	return {
		id,
		title: id,
		content: `${id} body`,
		updatedAt: at,
		createdAt: at,
		pinned: pinOrder !== null,
		pinOrder,
	};
}

async function open(page: Page, viewport: typeof WIDE, notes: unknown[]) {
	await page.setViewportSize(viewport);
	await page.addInitScript((n) => {
		localStorage.setItem("scratch-mock-notes", JSON.stringify(n));
	}, notes);
	await page.addInitScript(tauriMockInitScript);
	await page.goto("/");
	await expect(page.locator("header")).toBeVisible();
}

const setMock = (page: Page, values: Record<string, unknown>) =>
	page.evaluate((v) => Object.assign((window as any).__store, v), values);
const savedNote = (page: Page, id: string): Promise<MockNote> =>
	page.evaluate((i) => (window as any).__store.notes.find((n: any) => n.id === i), id);

const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const row = (page: Page, title: string) =>
	page.locator("aside li").filter({ has: page.locator(`[data-note-row][title="${title}"]`) });
const titles = (scope: Locator) =>
	scope.locator("[data-note-row]").evaluateAll((els) => els.map((e) => e.getAttribute("title")));

async function drag(page: Page, from: Locator, to: Locator) {
	const a = (await from.boundingBox())!;
	await page.mouse.move(a.x + 40, a.y + a.height / 2);
	await page.mouse.down();
	await page.mouse.move(a.x + 50, a.y + a.height / 2 + 8, { steps: 4 });
	// Measured after the drag starts: the drop zone may only exist now.
	const b = (await to.boundingBox())!;
	await page.mouse.move(b.x + 50, b.y + b.height / 2, { steps: 12 });
	await page.mouse.up();
}

test("docks beside the note in a wide window and remembers being hidden", async ({ page }) => {
	await open(page, WIDE, [note("a", 10)]);
	const aside = page.locator("aside");
	await row(page, "a").getByRole("button").first().click();
	await expect(page.locator(".tiptap")).toContainText("a body");
	await expect(aside).toBeInViewport();
	await expect(aside.locator("[aria-current='page']")).toHaveAttribute("title", "a");

	await page.keyboard.press("Control+\\");
	await expect(aside).not.toBeInViewport();
	await page.reload();
	await expect(page.getByRole("button", { name: "Show sidebar" })).toBeVisible();
	await expect(aside).not.toBeInViewport();
});

test("covers the note in a narrow window and closes after a pick", async ({ page }) => {
	await open(page, NARROW, [note("a", 10), note("b", 20)]);
	const aside = page.locator("aside");
	await expect(aside).not.toBeInViewport();
	await page.getByRole("button", { name: "Show sidebar" }).click();
	await expect(page.getByRole("searchbox", { name: "Search notes" })).toBeFocused();

	await page.keyboard.type("b bo");
	await page.keyboard.press("Enter");
	await expect(page.locator(".tiptap")).toContainText("b body");
	await expect(aside).not.toBeInViewport();
});

test("dragging pins, reorders and unpins notes", async ({ page }) => {
	await open(page, WIDE, [note("a", 10), note("b", 20), note("c", 30)]);
	await drag(page, row(page, "a"), section(page, "Pinned"));
	await expect.poll(() => titles(section(page, "Pinned"))).toEqual(["a"]);

	await drag(page, row(page, "c"), row(page, "a"));
	await expect.poll(() => titles(section(page, "Pinned"))).toEqual(["c", "a"]);

	await drag(page, row(page, "c"), row(page, "a"));
	await expect.poll(() => titles(section(page, "Pinned"))).toEqual(["a", "c"]);
	await expect.poll(async () => (await savedNote(page, "c")).pinOrder).toBe(1);

	await drag(page, row(page, "a"), row(page, "b"));
	await expect.poll(() => titles(section(page, "Pinned"))).toEqual(["c"]);
	await expect.poll(async () => (await savedNote(page, "a")).pinned).toBe(false);

	// A drop is not a click: nothing was opened.
	await expect(page.getByText("No note selected")).toBeVisible();
});

test("the edge resizes the sidebar and follows the pointer", async ({ page }) => {
	await open(page, WIDE, [note("a", 10)]);
	const edge = page.getByRole("separator", { name: "Resize sidebar" });
	const box = (await edge.boundingBox())!;
	await page.mouse.move(box.x + 3, 300);
	await page.mouse.down();
	await page.mouse.move(box.x + 63, 300, { steps: 10 });
	await page.mouse.up();
	await expect(edge).toHaveAttribute("aria-valuenow", "300");
	await page.reload();
	await expect(edge).toHaveAttribute("aria-valuenow", "300");
	await edge.dblclick();
	await expect(edge).toHaveAttribute("aria-valuenow", "240");
});

test("opening a note does not change its date or its place", async ({ page }) => {
	await open(page, WIDE, [note("new", 10), note("old", 9000)]);
	const before = await savedNote(page, "old");
	await row(page, "old").getByRole("button").first().click();
	await expect(page.locator(".tiptap")).toContainText("old body");
	await page.waitForTimeout(1100);
	await row(page, "new").getByRole("button").first().click();
	await expect(page.locator(".tiptap")).toContainText("new body");
	expect((await savedNote(page, "old")).updatedAt).toBe(before.updatedAt);
	expect(await titles(page.locator("aside"))).toEqual(["new", "old"]);
});

test("text typed while a save is running is kept", async ({ page }) => {
	await open(page, WIDE, [note("a", 10)]);
	await row(page, "a").getByRole("button").first().click();
	await setMock(page, { saveDelayMs: 600 });
	const editor = page.locator(".tiptap");
	await editor.pressSequentially(" first");
	await page.waitForTimeout(1000); // the autosave is now in flight
	await editor.pressSequentially(" second");
	await expect
		.poll(async () => (await savedNote(page, "a")).content, { timeout: 5000 })
		.toBe("a body first second");
});

test("undo in one note never brings back another note's text", async ({ page }) => {
	await open(page, WIDE, [note("a", 10), note("b", 20)]);
	await row(page, "a").getByRole("button").first().click();
	await expect(page.locator(".tiptap")).toContainText("a body");
	await row(page, "b").getByRole("button").first().click();
	await expect(page.locator(".tiptap")).toContainText("b body");
	await page.keyboard.press("ControlOrMeta+z");
	await page.waitForTimeout(200);
	await expect(page.locator(".tiptap")).toHaveText("b body");
});

test("a deleted note can be brought back", async ({ page }) => {
	await open(page, WIDE, [note("a", 10, 0), note("b", 20)]);
	await row(page, "a").hover();
	await page.getByRole("button", { name: "Delete a" }).click();
	await expect(row(page, "a")).toHaveCount(0);
	await page.getByRole("button", { name: "Undo" }).click();
	await expect.poll(() => titles(section(page, "Pinned"))).toEqual(["a"]);
	await expect(page.locator(".tiptap")).toContainText("a body");
});

test("a sync updates the open note instead of saving over it", async ({ page }) => {
	await open(page, WIDE, [note("a", 10)]);
	await row(page, "a").getByRole("button").first().click();
	await expect(page.locator(".tiptap")).toContainText("a body");
	await page.evaluate(() => {
		(window as any).__store.onSync = (s: any) => {
			s.notes[0].content = "from my other laptop";
		};
	});
	await page.getByRole("button", { name: /click to sync now/ }).click();
	await expect(page.locator(".tiptap")).toHaveText("from my other laptop");
	await page.waitForTimeout(1000);
	expect((await savedNote(page, "a")).content).toBe("from my other laptop");
});

test("a failed sync shows on the indicator, not as a crash", async ({ page }) => {
	await open(page, WIDE, [note("a", 10)]);
	await setMock(page, { syncError: "git error: fetch: offline" });
	// The launch sync may already have failed by now, which makes this a retry.
	await page.getByRole("button", { name: /click to (sync now|retry)/ }).click();
	await expect(page.getByRole("button", { name: /Sync failed: git error/ })).toBeVisible();
	await expect(page.getByText(/crash/i)).toHaveCount(0);
});

test("picking a note while on the board shows the note", async ({ page }) => {
	await open(page, WIDE, [note("a", 10)]);
	await page.getByTitle("Kanban", { exact: true }).click();
	await expect(page.getByText("In Progress")).toBeVisible();
	await row(page, "a").getByRole("button").first().click();
	await expect(page.locator(".tiptap")).toContainText("a body");
});

test("the window can be dragged by the space next to the title", async ({ page }) => {
	await open(page, NARROW, [note("a", 10)]);
	const title = (await page.getByTitle("Note title").boundingBox())!;
	const draggable = await page.evaluate(
		([x, y]) => document.elementFromPoint(x, y)?.hasAttribute("data-tauri-drag-region"),
		[title.x + title.width + 12, title.y + title.height / 2],
	);
	expect(draggable).toBe(true);
});

test("escape restores the title from before the edit", async ({ page }) => {
	await open(page, WIDE, [note("a", 10)]);
	await row(page, "a").getByRole("button").first().click();
	await page.getByTitle("Note title").click();
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("oops");
	await page.keyboard.press("Escape");
	await expect(page.getByTitle("Note title")).toHaveText("a");
});
