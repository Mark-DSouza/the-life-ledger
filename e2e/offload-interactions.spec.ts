import { test, expect, type Page } from "@playwright/test";
import { clearOffloaderItems, renderedTree, seedOffloaderItems } from "./offload-helpers";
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

// Item content renders inside an InlineEdit <input> (its value), not as a
// plain text node, so assertions below use toHaveValue()/li count, not
// getByText — a text-node locator never matches an <input>'s value.

/** Every mutation here fires immediately, unawaited, from a synchronous UI
 * event handler (no debounce, per this feature's persistence design) — the
 * actual fetch to the server fn can dispatch a tick after the triggering
 * action returns. `networkidle` can resolve in that gap before the fetch
 * has even started, so a reload right after can abort it mid-flight. Start
 * listening for the response before triggering the action to close that
 * race, rather than relying on the networkidle heuristic. */
function waitForServerFnResponse(page: Page) {
  return page.waitForResponse(
    (res) => res.request().method() === "POST" && res.url().includes("/_serverFn/"),
  );
}

test("capture creates a new root item and persists across reload", async ({ page }) => {
  await page.goto("/offload");
  await page.getByLabel("Capture a new item").fill("Call the dentist");
  const created = waitForServerFnResponse(page);
  await page.getByRole("button", { name: "Add" }).click();
  await created;
  await expect(page.locator("li input")).toHaveValue("Call the dentist");

  await page.reload();
  await expect(page.locator("li input")).toHaveValue("Call the dentist");
});

test("inline edit persists across reload", async ({ page }) => {
  await page.goto("/offload");
  await page.getByLabel("Capture a new item").fill("Draft newsletter");
  const created = waitForServerFnResponse(page);
  await page.getByRole("button", { name: "Add" }).click();
  await created;
  const input = page.locator("li input");
  await expect(input).toHaveValue("Draft newsletter");

  const edited = waitForServerFnResponse(page);
  await input.fill("Draft and send newsletter");
  await edited;
  await expect(input).toHaveValue("Draft and send newsletter");

  await page.reload();
  await expect(page.locator("li input")).toHaveValue("Draft and send newsletter");
});

test("deletes a leaf item", async ({ page }) => {
  await page.goto("/offload");
  await page.getByLabel("Capture a new item").fill("Throwaway task");
  const created = waitForServerFnResponse(page);
  await page.getByRole("button", { name: "Add" }).click();
  await created;
  await expect(page.locator("li input")).toHaveValue("Throwaway task");

  const deleted = waitForServerFnResponse(page);
  await page.getByRole("button", { name: "Delete" }).click();
  await deleted;
  await expect(page.locator("li")).toHaveCount(0);

  await page.reload();
  await expect(page.locator("li")).toHaveCount(0);
});

test("capturing right after a reload doesn't lose pre-existing items", async ({ page }) => {
  // Regression test: the capture bar used to be interactive before the
  // initial list load resolved, so a fast capture could complete first and
  // then get wiped out (or wipe out real data) when the load's snapshot
  // landed. The capture bar is now disabled until loading finishes, so this
  // exercises that exact interleaving without any manual synchronization —
  // Playwright's actionability auto-wait is the thing under test here.
  await page.goto("/offload");
  for (const text of ["Existing A", "Existing B", "Existing C"]) {
    const created = waitForServerFnResponse(page);
    await page.getByLabel("Capture a new item").fill(text);
    await page.getByRole("button", { name: "Add" }).click();
    await created;
  }
  await expect(page.locator("li")).toHaveCount(3);

  await page.reload();
  await page.getByLabel("Capture a new item").fill("Just captured");
  await page.getByRole("button", { name: "Add" }).click();

  await expect(page.locator("li")).toHaveCount(4);
  const values = await page
    .locator("li input")
    .evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
  expect(values.sort()).toEqual(["Existing A", "Existing B", "Existing C", "Just captured"].sort());
});

const BLOCKED = "Blocked: has un-done sub-tasks";

/** Opens the reply form under `parent`, types `content`, submits with Enter
 * and waits for the create to land. */
async function reply(page: Page, parent: string, content: string) {
  await page.getByRole("button", { name: `Reply to ${parent}`, exact: true }).click();
  await page.getByLabel(`Sub-task under ${parent}`, { exact: true }).fill(content);
  const created = waitForServerFnResponse(page);
  await page.keyboard.press("Enter");
  await created;
}

test("replying nests a child under its parent, to any depth, and persists", async ({ page }) => {
  await page.goto("/offload");
  await page.getByLabel("Capture a new item").fill("Plan the trip");
  const created = waitForServerFnResponse(page);
  await page.getByRole("button", { name: "Add" }).click();
  await created;

  await reply(page, "Plan the trip", "Book flights");
  await reply(page, "Book flights", "Compare airlines");
  await reply(page, "Compare airlines", "Check baggage fees");
  await reply(page, "Plan the trip", "Find a hotel");

  const expected = [
    [1, "Plan the trip"],
    [2, "Book flights"],
    [3, "Compare airlines"],
    [4, "Check baggage fees"],
    [2, "Find a hotel"],
  ];
  await expect.poll(() => renderedTree(page)).toEqual(expected);

  await page.reload();
  await expect.poll(() => renderedTree(page)).toEqual(expected);
});

test("the chevron collapses a subtree in place and expands it again", async ({ page }) => {
  await seedOffloaderItems([
    {
      content: "Root",
      children: [{ content: "Child", children: [{ content: "Grandchild" }] }],
    },
    { content: "Other root" },
  ]);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(4);

  await page.getByRole("button", { name: "Collapse Root", exact: true }).click();
  await expect
    .poll(() => renderedTree(page))
    .toEqual([
      [1, "Root"],
      [1, "Other root"],
    ]);

  await page.getByRole("button", { name: "Expand Root", exact: true }).click();
  await expect
    .poll(() => renderedTree(page))
    .toEqual([
      [1, "Root"],
      [2, "Child"],
      [3, "Grandchild"],
      [1, "Other root"],
    ]);
});

test("done is blocked while a direct child is un-done, then toggles once it isn't", async ({
  page,
}) => {
  await seedOffloaderItems([
    { content: "Parent", children: [{ content: "Done child", done: true }, { content: "Child" }] },
  ]);
  await page.goto("/offload");

  const markParent = page.getByRole("button", { name: "Mark Parent complete", exact: true });
  await expect(markParent).toBeDisabled();
  await expect(markParent).toHaveAttribute("title", BLOCKED);

  const childDone = waitForServerFnResponse(page);
  await page.getByRole("button", { name: "Mark Child complete", exact: true }).click();
  await childDone;
  await expect(markParent).toBeEnabled();
  await expect(markParent).not.toHaveAttribute("title", BLOCKED);

  const parentDone = waitForServerFnResponse(page);
  await markParent.click();
  expect((await parentDone).ok()).toBe(true);
  const parentIsDone = page.getByRole("button", { name: "Mark Parent incomplete", exact: true });
  await expect(parentIsDone).toBeVisible();

  await page.reload();
  await expect(parentIsDone).toBeVisible();
});

test("delete is blocked while a direct child is un-done, then deletes once it isn't", async ({
  page,
}) => {
  await seedOffloaderItems([{ content: "Parent", children: [{ content: "Child" }] }]);
  await page.goto("/offload");

  const deleteParent = page.getByRole("button", { name: "Delete Parent", exact: true });
  await expect(deleteParent).toBeDisabled();
  await expect(deleteParent).toHaveAttribute("title", BLOCKED);

  // Removing the un-done child unblocks the gate just as finishing it would.
  const childDeleted = waitForServerFnResponse(page);
  await page.getByRole("button", { name: "Delete Child", exact: true }).click();
  await childDeleted;
  await expect(deleteParent).toBeEnabled();

  const parentDeleted = waitForServerFnResponse(page);
  await deleteParent.click();
  expect((await parentDeleted).ok()).toBe(true);
  await expect(page.locator("li")).toHaveCount(0);

  await page.reload();
  await expect(page.getByText("Nothing offloaded yet")).toBeVisible();
});

test("delete stays blocked by an un-done grandchild under a done child", async ({ page }) => {
  // Regression: a direct-children-only delete gate let this delete through,
  // and parent_id's ON DELETE CASCADE then destroyed the un-done grandchild.
  await seedOffloaderItems([
    {
      content: "Parent",
      children: [{ content: "Done child", done: true, children: [{ content: "Grandchild" }] }],
    },
  ]);
  await page.goto("/offload");

  const deleteParent = page.getByRole("button", { name: "Delete Parent", exact: true });
  await expect(deleteParent).toBeDisabled();
  await expect(deleteParent).toHaveAttribute("title", BLOCKED);
  // Done is still governed by direct children only, and the one child is done.
  await expect(
    page.getByRole("button", { name: "Mark Parent complete", exact: true }),
  ).toBeEnabled();

  const grandchildDone = waitForServerFnResponse(page);
  await page.getByRole("button", { name: "Mark Grandchild complete", exact: true }).click();
  await grandchildDone;
  await expect(deleteParent).toBeEnabled();

  const parentDeleted = waitForServerFnResponse(page);
  await deleteParent.click();
  expect((await parentDeleted).ok()).toBe(true);
  await expect(page.locator("li")).toHaveCount(0);

  await page.reload();
  await expect(page.getByText("Nothing offloaded yet")).toBeVisible();
});
