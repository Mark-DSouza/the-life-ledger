import { test, expect, type Page } from "@playwright/test";
import {
  clearOffloaderItems,
  dragOver,
  dragRow,
  PHONE,
  pinch,
  renderedDiagram,
  renderedTree,
  seedOffloaderItems,
  storedPositions,
  touchDragRow,
} from "./offload-helpers";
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

test("a subtree collapsed in the list is marked on its node in the tree, with what it hides", async ({
  page,
}) => {
  await seedOffloaderItems([
    {
      content: "Root",
      children: [{ content: "Child", children: [{ content: "Grandchild" }] }],
    },
    { content: "Other root" },
  ]);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(4);
  const diagram = page.getByRole("region", { name: "Tree diagram" });

  await page.getByRole("button", { name: "Collapse Root", exact: true }).click();
  await expect
    .poll(() => renderedDiagram(page))
    .toEqual([
      [1, "Root", null],
      [1, "Other root", null],
    ]);
  await expect(diagram.getByText("+2", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Expand Root", exact: true }).click();
  await expect.poll(() => renderedDiagram(page)).toHaveLength(4);
  await expect(diagram.getByText("+2", { exact: true })).toHaveCount(0);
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

test("dragging reorders an item within its tier, and persists", async ({ page }) => {
  await seedOffloaderItems([{ content: "First" }, { content: "Second" }, { content: "Third" }]);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(3);

  const moved = waitForServerFnResponse(page);
  await dragRow(page, "Third", "First");
  expect((await moved).ok()).toBe(true);

  const expected = [
    [1, "Third"],
    [1, "First"],
    [1, "Second"],
  ];
  await expect.poll(() => renderedTree(page)).toEqual(expected);
  await page.reload();
  await expect.poll(() => renderedTree(page)).toEqual(expected);
});

test("a drop into a gap bisected past 20 decimal places renumbers the sibling group", async ({
  page,
}) => {
  // As if First and Second had been bisected between twenty times already.
  await seedOffloaderItems([
    { content: "First", position: "0" },
    { content: "Second", position: "0.00000000000000000001" },
    { content: "Third", position: "1" },
  ]);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(3);

  // Up onto Second lands above it, between First and Second: a midpoint
  // with 21 decimal places, so the group is renumbered first.
  const moved = waitForServerFnResponse(page);
  await dragRow(page, "Third", "Second");
  expect((await moved).ok()).toBe(true);

  const expected = [
    [1, "First"],
    [1, "Third"],
    [1, "Second"],
  ];
  await expect.poll(() => renderedTree(page)).toEqual(expected);
  expect(await storedPositions()).toEqual({ First: "0", Third: "0.5", Second: "1" });
  await page.reload();
  await expect.poll(() => renderedTree(page)).toEqual(expected);
});

test("dragging a parent into another thread carries its whole subtree, and persists", async ({
  page,
}) => {
  await seedOffloaderItems([
    {
      content: "Alpha",
      children: [
        {
          content: "Alpha child",
          children: [{ content: "Alpha grandchild", children: [{ content: "Alpha leaf" }] }],
        },
      ],
    },
    { content: "Beta", children: [{ content: "Beta child" }] },
  ]);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(6);

  // Down onto "Beta child" lands just below it, at its depth: a second
  // child of Beta.
  const moved = waitForServerFnResponse(page);
  await dragRow(page, "Alpha child", "Beta child");
  expect((await moved).ok()).toBe(true);

  const expected = [
    [1, "Alpha"],
    [1, "Beta"],
    [2, "Beta child"],
    [2, "Alpha child"],
    [3, "Alpha grandchild"],
    [4, "Alpha leaf"],
  ];
  await expect.poll(() => renderedTree(page)).toEqual(expected);
  await page.reload();
  await expect.poll(() => renderedTree(page)).toEqual(expected);
});

test("dragging a nested item left promotes it to a root thread, and persists", async ({ page }) => {
  await seedOffloaderItems([
    { content: "Alpha", children: [{ content: "Alpha child", children: [{ content: "Leaf" }] }] },
    { content: "Beta" },
  ]);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(4);

  // Same slot, one and a half indents left: past the half-indent rounding.
  const moved = waitForServerFnResponse(page);
  await dragRow(page, "Alpha child", "Alpha child", -1.5);
  expect((await moved).ok()).toBe(true);

  const expected = [
    [1, "Alpha"],
    [1, "Alpha child"],
    [2, "Leaf"],
    [1, "Beta"],
  ];
  await expect.poll(() => renderedTree(page)).toEqual(expected);
  await page.reload();
  await expect.poll(() => renderedTree(page)).toEqual(expected);
});

test("a keyboard drag reparents with Left and Right, and persists", async ({ page }) => {
  await seedOffloaderItems([
    { content: "Pack the bags", children: [{ content: "Find the passports" }] },
    { content: "Book a taxi" },
    { content: "Buy sunscreen" },
  ]);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(4);
  const handle = page.getByRole("button", { name: "Drag Buy sunscreen", exact: true });

  // Each key's move reaches the next through a few React renders, so every
  // step waits for the tree diagram's live preview to show it before the
  // next key: Playwright types far faster than a person would.
  const press = async (key: string, preview: (string | number | null)[][]) => {
    await page.keyboard.press(key);
    await expect.poll(() => renderedDiagram(page)).toEqual(preview);
  };
  const atRoot = [
    [1, "Pack the bags", null],
    [2, "Find the passports", "Pack the bags"],
    [1, "Buy sunscreen", null],
    [1, "Book a taxi", null],
  ];
  const inPack = [
    [1, "Pack the bags", null],
    [2, "Find the passports", "Pack the bags"],
    [2, "Buy sunscreen", "Pack the bags"],
    [1, "Book a taxi", null],
  ];
  const inPassports = [
    [1, "Pack the bags", null],
    [2, "Find the passports", "Pack the bags"],
    [3, "Buy sunscreen", "Find the passports"],
    [1, "Book a taxi", null],
  ];

  // Space picks it up; Up moves it above "Book a taxi", just below "Find
  // the passports"; each Right nests it one tier deeper, until a third has
  // no deeper tier to go to there and changes nothing — so one Left is
  // enough to come back out a tier. Space drops it.
  await handle.focus();
  await page.keyboard.press("Space");
  await expect(handle).toHaveAttribute("aria-pressed", "true");
  await press("ArrowUp", atRoot);
  await press("ArrowRight", inPack);
  await press("ArrowRight", inPassports);
  await press("ArrowRight", inPassports);
  await press("ArrowLeft", inPack);
  await press("ArrowRight", inPassports);
  const nested = waitForServerFnResponse(page);
  await page.keyboard.press("Space");
  expect((await nested).ok()).toBe(true);
  const expected = [
    [1, "Pack the bags"],
    [2, "Find the passports"],
    [3, "Buy sunscreen"],
    [1, "Book a taxi"],
  ];
  await expect.poll(() => renderedTree(page)).toEqual(expected);
  await page.reload();
  await expect.poll(() => renderedTree(page)).toEqual(expected);

  // Back out again with Left, in place: two tiers up, a root once more.
  await handle.focus();
  await page.keyboard.press("Space");
  await expect(handle).toHaveAttribute("aria-pressed", "true");
  await press("ArrowLeft", inPack);
  await press("ArrowLeft", atRoot);
  const promoted = waitForServerFnResponse(page);
  await page.keyboard.press("Space");
  expect((await promoted).ok()).toBe(true);
  await expect
    .poll(() => renderedTree(page))
    .toEqual([
      [1, "Pack the bags"],
      [2, "Find the passports"],
      [1, "Buy sunscreen"],
      [1, "Book a taxi"],
    ]);
});

test("an item's own descendants are never offered as a place to drop it", async ({ page }) => {
  await seedOffloaderItems([
    { content: "Parent", children: [{ content: "Child", children: [{ content: "Grandchild" }] }] },
    { content: "Other" },
  ]);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(4);

  await dragOver(page, "Parent", "Other");
  // Mid-drag, the subtree travels with the item instead of being rows to
  // hover: neither descendant is rendered as a drop slot.
  await expect
    .poll(() => renderedTree(page))
    .toEqual([
      [1, "Parent"],
      [1, "Other"],
    ]);
  await expect(page.getByText("+2 carried")).toBeVisible();
  await page.mouse.up();
});

test("a reparent drag in the list redraws the tree diagram live, mid-drag and after the drop", async ({
  page,
}) => {
  await seedOffloaderItems([
    { content: "Alpha", children: [{ content: "Alpha child", children: [{ content: "Leaf" }] }] },
    { content: "Beta", children: [{ content: "Beta child" }] },
  ]);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(5);
  await expect
    .poll(() => renderedDiagram(page))
    .toEqual([
      [1, "Alpha", null],
      [2, "Alpha child", "Alpha"],
      [3, "Leaf", "Alpha child"],
      [1, "Beta", null],
      [2, "Beta child", "Beta"],
    ]);
  // Survives in-page updates, but not a reload.
  await page.evaluate(() => ((window as unknown as { sameDocument: boolean }).sameDocument = true));

  // Down onto "Beta child" lands just below it: a second child of Beta.
  // While the button is still held, the diagram already draws the item —
  // with the subtree it carries — under its projected parent.
  const expected = [
    [1, "Alpha", null],
    [1, "Beta", null],
    [2, "Beta child", "Beta"],
    [2, "Alpha child", "Beta"],
    [3, "Leaf", "Alpha child"],
  ];
  await dragOver(page, "Alpha child", "Beta child");
  await expect.poll(() => renderedDiagram(page)).toEqual(expected);

  const moved = waitForServerFnResponse(page);
  await page.mouse.up();
  expect((await moved).ok()).toBe(true);
  await expect.poll(() => renderedDiagram(page)).toEqual(expected);
  expect(
    await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument),
  ).toBe(true);
});

test("a row glows at rest, and the dragged row and its ghost take the stronger drag glow", async ({
  page,
}) => {
  await seedOffloaderItems([{ content: "First" }, { content: "Second" }]);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(2);

  // The card inside a row's <li>; the list is flat, so each <li> holds one.
  const card = (content: string) =>
    page
      .locator("li")
      .filter({ has: page.getByRole("button", { name: `Drag ${content}`, exact: true }) })
      .locator("> div")
      .first();
  // The overlay renders the content as text; a row renders it as an input value.
  const ghost = page.locator("div.synthwave-dragging", {
    has: page.getByText("First", { exact: true }),
  });

  await expect(card("First")).toHaveClass(/\bsynthwave-glow-ring\b/);
  await expect(card("First")).not.toHaveClass(/\bsynthwave-dragging\b/);
  await expect(ghost).toHaveCount(0);

  await dragOver(page, "First", "Second");
  await expect(card("First")).toHaveClass(/\bsynthwave-dragging\b/);
  await expect(card("Second")).not.toHaveClass(/\bsynthwave-dragging\b/);
  await expect(ghost).toHaveCount(1);

  const moved = waitForServerFnResponse(page);
  await page.mouse.up();
  expect((await moved).ok()).toBe(true);
  await expect(ghost).toHaveCount(0);
  await expect(card("First")).toHaveClass(/\bsynthwave-glow-ring\b/);
  await expect(card("First")).not.toHaveClass(/\bsynthwave-dragging\b/);
});

/** The diagram's drawing frame: the box its pan/zoom content is clipped to. */
const diagramFrame = (page: Page) =>
  page.getByRole("region", { name: "Tree diagram" }).locator(".overflow-hidden").first();

/** Whether the label of the node titled `content` lies wholly inside the
 * diagram's frame, horizontally. */
async function labelFitsFrame(page: Page, content: string) {
  const frame = (await diagramFrame(page).boundingBox())!;
  const label = (await page
    .getByRole("region", { name: "Tree diagram" })
    .locator("[data-node-id]", { has: page.locator(`title:text-is("${content}")`) })
    .locator("text")
    .boundingBox())!;
  return label.x >= frame.x && label.x + label.width <= frame.x + frame.width;
}

const FOUR_TIERS = [
  {
    content: "Redo the kitchen backsplash",
    children: [
      {
        content: "Pick tile pattern",
        children: [
          { content: "Order sample tiles", children: [{ content: "Check the delivery date" }] },
        ],
      },
    ],
  },
];

test("a four-tier tree opens whole, at 100%, beside the list", async ({ page }) => {
  await seedOffloaderItems(FOUR_TIERS);
  await page.goto("/offload");
  await expect(page.locator("li")).toHaveCount(4);
  const diagram = page.getByRole("region", { name: "Tree diagram" });
  await expect(diagram.getByText("100%")).toBeVisible();
  expect(await labelFitsFrame(page, "Check the delivery date")).toBe(true);
});

test("wide screens show both panels side by side, with no tabs", async ({ page }) => {
  await page.goto("/offload");
  const list = page.getByRole("region", { name: "List" });
  const diagram = page.getByRole("region", { name: "Tree diagram" });
  await expect(list).toBeVisible();
  await expect(diagram).toBeVisible();
  await expect(page.getByRole("tablist", { name: "Offloader view" })).toBeHidden();
  const listBox = (await list.boundingBox())!;
  const diagramBox = (await diagram.boundingBox())!;
  expect(diagramBox.x).toBeGreaterThan(listBox.x + listBox.width);
});

test.describe("phone layout", () => {
  test.use(PHONE);

  const tab = (page: Page, name: "List" | "Tree") =>
    page.getByRole("tablist", { name: "Offloader view" }).getByRole("tab", { name });

  test("a four-tier tree too wide for the Tree tab opens zoomed out to fit", async ({ page }) => {
    await seedOffloaderItems(FOUR_TIERS);
    await page.goto("/offload");
    await expect(page.locator("li")).toHaveCount(4);
    // The tab was hidden, with no width to fit to, until now.
    await tab(page, "Tree").tap();
    const diagram = page.getByRole("region", { name: "Tree diagram" });
    await expect(diagram.getByText("100%")).toHaveCount(0);
    expect(await labelFitsFrame(page, "Check the delivery date")).toBe(true);

    // Reset returns to that starting view, not to 100%.
    const zoom = await diagram.getByText(/^\d+%$/).textContent();
    await diagram.getByRole("button", { name: "Zoom in" }).tap();
    await expect(diagram.getByText(zoom!, { exact: true })).toHaveCount(0);
    await diagram.getByRole("button", { name: "Reset view" }).tap();
    await expect(diagram.getByText(zoom!, { exact: true })).toBeVisible();
  });

  test("List and Tree are tabs, each panel taking the whole screen", async ({ page }) => {
    const root = "Plan the long weekend trip down to the coast";
    await seedOffloaderItems([{ content: root, children: [{ content: "Book flights" }] }]);
    await page.goto("/offload");
    const list = page.getByRole("region", { name: "List" });
    const diagram = page.getByRole("region", { name: "Tree diagram" });
    await expect(page.locator("li")).toHaveCount(2);

    await expect(tab(page, "List")).toHaveAttribute("aria-selected", "true");
    await expect(list).toBeVisible();
    await expect(diagram).toBeHidden();
    // A long row shrinks to fit rather than widening the page past the screen.
    const pageWidth = () => page.evaluate(() => document.documentElement.scrollWidth);
    expect(await pageWidth()).toBeLessThanOrEqual(PHONE.viewport.width);

    await tab(page, "Tree").tap();
    await expect(tab(page, "Tree")).toHaveAttribute("aria-selected", "true");
    await expect(tab(page, "List")).toHaveAttribute("aria-selected", "false");
    await expect(diagram).toBeVisible();
    await expect(list).toBeHidden();
    // As wide as the tab bar, and tall enough to reach the foot of the
    // screen without scrolling: not half of a stacked pair.
    const tabsBox = (await page.getByRole("tablist", { name: "Offloader view" }).boundingBox())!;
    const diagramBox = (await diagram.boundingBox())!;
    expect(diagramBox.width).toBeCloseTo(tabsBox.width, 0);
    const bottom = diagramBox.y + diagramBox.height;
    expect(bottom).toBeGreaterThan(PHONE.viewport.height - 64);
    expect(bottom).toBeLessThanOrEqual(PHONE.viewport.height);
    expect(await renderedDiagram(page)).toEqual([
      [1, root, null],
      [2, "Book flights", root],
    ]);

    await tab(page, "List").tap();
    await expect(list).toBeVisible();
    await expect(diagram).toBeHidden();
    await expect(page.locator("li input").first()).toHaveValue(root);
  });

  test("long-press drag reparents a row on the List tab, and the Tree tab shows it", async ({
    page,
  }) => {
    await seedOffloaderItems([
      { content: "Pack the bags" },
      { content: "Book a taxi" },
      { content: "Buy sunscreen" },
    ]);
    await page.goto("/offload");
    await expect(page.locator("li")).toHaveCount(3);

    // From below onto "Book a taxi" lands above it, one indent in: under
    // "Pack the bags".
    const moved = waitForServerFnResponse(page);
    await touchDragRow(page, "Buy sunscreen", "Book a taxi", 1);
    expect((await moved).ok()).toBe(true);
    const expected = [
      [1, "Pack the bags"],
      [2, "Buy sunscreen"],
      [1, "Book a taxi"],
    ];
    await expect.poll(() => renderedTree(page)).toEqual(expected);

    await tab(page, "Tree").tap();
    expect(await renderedDiagram(page)).toEqual([
      [1, "Pack the bags", null],
      [2, "Buy sunscreen", "Pack the bags"],
      [1, "Book a taxi", null],
    ]);

    await page.reload();
    await expect(page.locator("li")).toHaveCount(3);
    expect(await renderedTree(page)).toEqual(expected);
  });

  test("pinching the tree zooms it, and the zoom survives a trip to the List tab", async ({
    page,
  }) => {
    await seedOffloaderItems([
      { content: "Plan the trip", children: [{ content: "Book flights" }] },
    ]);
    await page.goto("/offload");
    await expect(page.locator("li")).toHaveCount(2);
    await tab(page, "Tree").tap();
    const diagram = page.getByRole("region", { name: "Tree diagram" });
    await expect(diagram.getByText("100%")).toBeVisible();

    const box = (await diagram.boundingBox())!;
    const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await pinch(page, centre, 100, 200);
    await expect(diagram.getByText("200%")).toBeVisible();
    await pinch(page, centre, 200, 50);
    await expect(diagram.getByText("50%")).toBeVisible();

    await tab(page, "List").tap();
    await tab(page, "Tree").tap();
    await expect(diagram.getByText("50%")).toBeVisible();
  });
});
