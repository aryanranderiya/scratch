import { expect, test } from "@playwright/test";
import { tauriMockInitScript } from "./mockTauri";

test.use({ viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
	await page.addInitScript(tauriMockInitScript);
});

test("board view shows columns and PR cards, toggles back to notes", async ({ page }) => {
	await page.goto("/");
	await page.getByTitle("Kanban").click();

	for (const name of ["New", "In Progress", "Needs Review", "Manually Tested", "Done"]) {
		await expect(page.getByText(name, { exact: true })).toBeVisible();
	}

	await expect(page.getByText("#897")).toBeVisible();
	await expect(page.getByText("#894")).toBeVisible();

	// Merged card shows purple icon + chip, closed card red icon + chip
	const mergedCard = page.locator("div[title^='feat(agents): env-configurable']");
	if ((await mergedCard.count()) > 0) {
		await expect(mergedCard.locator("[data-icon]").first()).toHaveCSS("color", "rgb(130, 80, 223)");
		await expect(mergedCard.getByText("Merged", { exact: true })).toBeVisible();
	}

	await page.getByTitle("Scratchpad", { exact: true }).click();
	await expect(page.getByText("Untitled")).toBeVisible();
	await expect(page.getByTitle("Kanban")).toBeVisible();
});

test("adds a column via the inline input", async ({ page }) => {
	await page.goto("/");
	await page.getByTitle("Kanban").click();

	await page.getByText("Add column").click();
	const input = page.getByPlaceholder("New Column");
	await input.fill("Custom Column");
	await input.press("Enter");

	await expect(page.getByText("Custom Column", { exact: true })).toBeVisible();
	await expect
		.poll(() =>
			page.evaluate(() => {
				const store = (
					window as unknown as { __store?: { board?: { columns?: Array<{ name: string }> } } }
				).__store;
				return store?.board?.columns?.map((c) => c.name) ?? [];
			}),
		)
		.toContain("Custom Column");
});

test("drags a PR card between columns and persists the board", async ({ page }) => {
	await page.goto("/");
	await page.getByTitle("Kanban").click();

	const card = page.locator(".cursor-grab", { hasText: "gaia#897" });
	await expect(card).toBeVisible();

	const targetColumn = page.getByText("In Progress", { exact: true }).locator("xpath=../..");

	const from = (await card.boundingBox())!;
	const to = (await targetColumn.boundingBox())!;
	const endX = to.x + to.width / 2;
	const endY = to.y + to.height / 2;
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
	await page.mouse.down();
	await page.waitForTimeout(100);
	for (let i = 1; i <= 10; i++) {
		await page.mouse.move(
			from.x + from.width / 2 + ((endX - from.x - from.width / 2) * i) / 10,
			from.y + from.height / 2 + ((endY - from.y - from.height / 2) * i) / 10,
		);
		await page.waitForTimeout(40);
	}
	await page.waitForTimeout(250);
	await page.mouse.up();

	await expect
		.poll(
			() =>
				page.evaluate(() => {
					const store = (
						window as unknown as { __store?: { board?: { cards?: Record<string, string> } } }
					).__store;
					return store?.board?.cards?.["theexperiencecompany/gaia#897"] ?? null;
				}),
			{ timeout: 5000 },
		)
		.toBe("in-progress");

	await expect(targetColumn.getByText("#897")).toBeVisible();
});

test("filters PRs by repo from the top bar and supports select all / none", async ({ page }) => {
	await page.goto("/");
	await page.getByTitle("Kanban").click();

	await expect(page.getByText("#897")).toBeVisible();
	await expect(page.getByText("#12")).toBeVisible();

	// Hide one repo via the filter menu in the top bar
	await page.getByTitle("Filter repos").click();
	await page
		.locator("[class*='surface-raised']")
		.getByRole("button", { name: "testuser/pet-project", exact: true })
		.click();
	await page.mouse.click(5, 5); // close the popover

	await expect(page.getByText("#897")).toBeVisible();
	await expect(page.getByText("#12")).not.toBeVisible();

	// Select none hides everything
	await page.getByTitle("Filter repos").click();
	await page.getByText("Select none").click();
	await page.mouse.click(5, 5);
	await expect(page.getByText("No pull requests match the current filter")).toBeVisible();

	// Select all restores everything
	await page.getByTitle("Filter repos").click();
	await page.getByText("Select all").click();
	await page.mouse.click(5, 5);
	await expect(page.getByText("#897")).toBeVisible();
	await expect(page.getByText("#12")).toBeVisible();
});

test("resizing a column follows the pointer", async ({ page }) => {
	await page.setViewportSize({ width: 900, height: 600 });
	await page.goto("/");
	await page.getByTitle("Kanban", { exact: true }).click();
	const edge = page.getByTitle("Resize column").first();
	const before = (await edge.boundingBox())!;
	await page.mouse.move(before.x + 4, 300);
	await page.mouse.down();
	await page.mouse.move(before.x + 44, 300, { steps: 10 });
	await page.mouse.up();
	const after = (await edge.boundingBox())!;
	expect(Math.round(after.x - before.x)).toBe(40);
});

test("dragging a card keeps the columns of cards the repo filter hides", async ({ page }) => {
	await page.addInitScript(() => {
		localStorage.setItem("scratch.board.hiddenRepos", JSON.stringify(["testuser/pet-project"]));
	});
	await page.goto("/");
	await page.evaluate(() => {
		(window as any).__store.onSync = (s: any) => {
			s.board.cards = { "testuser/pet-project#12": "done" };
		};
	});
	await page.getByRole("button", { name: /click to sync now/ }).click();
	await page.getByTitle("Kanban", { exact: true }).click();
	const card = (await page.getByTitle("chore: release master").boundingBox())!;
	const target = (await page.getByText("In Progress").boundingBox())!;
	await page.mouse.move(card.x + 30, card.y + 20);
	await page.mouse.down();
	await page.mouse.move(target.x + 40, target.y + 60, { steps: 15 });
	await page.mouse.up();
	const cards = () => page.evaluate(() => (window as any).__store.board.cards);
	await expect.poll(cards).toMatchObject({
		"theexperiencecompany/gaia#897": "in-progress",
		"testuser/pet-project#12": "done",
	});
});
