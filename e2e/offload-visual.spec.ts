import { test, expect } from "@playwright/test";
import { clearOffloaderItems, dragOver, PHONE, seedOffloaderItems } from "./offload-helpers";
import { AUTH_FILE } from "./global-setup";

test.use({ storageState: AUTH_FILE });

// Clear both before AND after each test (not just before): with retries
// enabled in CI, a failed attempt's leftover rows could otherwise still be
// there when a *different* test's attempt runs next, since Playwright
// doesn't guarantee retries happen immediately after the test they belong
// to — a beforeEach-only clear left a real cross-test leakage gap in CI.
test.beforeEach(async () => {
  await clearOffloaderItems();
});
test.afterEach(async () => {
  await clearOffloaderItems();
});

test("empty state", async ({ page }) => {
  await page.goto("/offload");
  await expect(page.getByText("Nothing offloaded yet")).toBeVisible();
  await expect(page.locator("main")).toHaveScreenshot("offload-empty-state.png");
});

test("single root item, no children", async ({ page }) => {
  await page.goto("/offload");
  await page.getByLabel("Capture a new item").fill("Buy groceries");
  await page.getByRole("button", { name: "Add" }).click();
  // Item content renders inside an InlineEdit <input> (its value), not as a
  // plain text node, so this asserts on the input's value, not getByText.
  await expect(page.locator("li input")).toHaveValue("Buy groceries");
  await expect(page.locator("main")).toHaveScreenshot("offload-single-item.png");
});

test("multi-level nested thread", async ({ page }) => {
  await seedOffloaderItems([
    {
      content: "Redo the kitchen backsplash",
      children: [
        {
          content: "Pick tile pattern",
          children: [
            { content: "Measure wall dimensions", done: true },
            { content: "Order sample tiles", children: [{ content: "Check the delivery date" }] },
          ],
        },
        { content: "Buy grout and spacers" },
      ],
    },
    { content: "Read 'The Mom Test'" },
  ]);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(7);
  await expect(page.locator("main")).toHaveScreenshot("offload-nested-thread.png");
});

test("done item with an un-done child, gating visible", async ({ page }) => {
  // Reachable in the app by replying to an item after marking it done.
  await seedOffloaderItems([
    {
      content: "Ship the release",
      done: true,
      children: [{ content: "Write the changelog" }],
    },
  ]);
  await page.goto("/offload");
  await expect(page.getByRole("button", { name: "Delete Ship the release" })).toBeDisabled();
  await expect(page.locator("main")).toHaveScreenshot("offload-done-gated.png");
});

test("tree diagram zoomed in and panned", async ({ page }) => {
  await seedOffloaderItems([
    {
      content: "Redo the kitchen backsplash",
      children: [
        {
          content: "Pick tile pattern",
          children: [
            { content: "Measure wall dimensions", done: true },
            { content: "Order sample tiles", children: [{ content: "Check the delivery date" }] },
          ],
        },
        { content: "Buy grout and spacers" },
      ],
    },
    { content: "Read 'The Mom Test'" },
  ]);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(7);

  const diagram = page.getByRole("region", { name: "Tree diagram" });
  await diagram.getByRole("button", { name: "Zoom in" }).click();
  await diagram.getByRole("button", { name: "Zoom in" }).click();
  await expect(diagram.getByText("144%")).toBeVisible();

  // Zooming about the centre pushed the roots off the top-left edge; drag
  // the canvas down and to the right to bring them back.
  const box = (await diagram.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 100, y + 120, { steps: 8 });
  await page.mouse.up();

  await expect(diagram).toHaveScreenshot("offload-tree-zoomed-panned.png");
});

test("item mid-drag, projected one tier deeper into another thread", async ({ page }) => {
  await seedOffloaderItems([
    {
      content: "Plan the trip",
      children: [{ content: "Book flights", children: [{ content: "Compare airlines" }] }],
    },
    { content: "Renew passport", children: [{ content: "Find the old one" }] },
  ]);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(5);

  // Held, not dropped: the slot row re-indented to the projected depth,
  // the carried subtree folded away, and the overlay ghost under the pointer.
  await dragOver(page, "Book flights", "Find the old one", 28);
  await expect(page.getByText("+1 carried")).toBeVisible();
  await expect(page.locator("main")).toHaveScreenshot("offload-mid-drag.png");
  await page.mouse.up();
});

test.describe("phone layout", () => {
  test.use(PHONE);

  const seedThread = () =>
    seedOffloaderItems([
      {
        content: "Redo the kitchen backsplash",
        children: [
          {
            content: "Pick tile pattern",
            children: [
              { content: "Measure wall dimensions", done: true },
              { content: "Order sample tiles", children: [{ content: "Check the delivery date" }] },
            ],
          },
          { content: "Buy grout and spacers" },
        ],
      },
      { content: "Read 'The Mom Test'" },
    ]);

  test("List tab", async ({ page }) => {
    await seedThread();
    await page.goto("/offload");
    await expect(page.locator("li")).toHaveCount(7);
    await expect(page).toHaveScreenshot("offload-phone-list-tab.png");
  });

  test("Tree tab", async ({ page }) => {
    await seedThread();
    await page.goto("/offload");
    await expect(page.locator("li")).toHaveCount(7);
    await page.getByRole("tab", { name: "Tree" }).tap();
    await expect(page.getByRole("region", { name: "Tree diagram" })).toBeVisible();
    await expect(page).toHaveScreenshot("offload-phone-tree-tab.png");
  });
});
