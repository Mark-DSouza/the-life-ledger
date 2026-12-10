import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { AUTH_FILE } from "./global-setup";

type StoredSession = { access_token: string; user: { id: string } };

function loadTestUserSession(): StoredSession {
  const state = JSON.parse(readFileSync(AUTH_FILE, "utf-8")) as {
    origins: { localStorage: { name: string; value: string }[] }[];
  };
  const entry = state.origins[0]?.localStorage[0];
  if (!entry) throw new Error("No stored Supabase session found — did globalSetup run?");
  return JSON.parse(entry.value) as StoredSession;
}

/** PostgREST as the e2e test user — anon key plus the user's own JWT, so
 * these calls go through the same RLS policies the app does. */
async function rest(
  session: StoredSession,
  path: string,
  init: { method: string; body?: unknown },
) {
  const url = process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL;
  const anonKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY;
  const res = await fetch(`${url}/rest/v1/${path}`, {
    method: init.method,
    headers: {
      apikey: anonKey!,
      Authorization: `Bearer ${session.access_token}`,
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) {
    throw new Error(`${init.method} ${path} failed: ${res.status} ${await res.text()}`);
  }
  return res;
}

/** Wipes every offloader_items row for the dedicated e2e test user, so each
 * spec starts from a known-empty state despite running against real
 * Supabase (no separate integration/mock seam for this feature). */
export async function clearOffloaderItems() {
  const session = loadTestUserSession();
  await rest(session, `offloader_items?user_id=eq.${session.user.id}`, { method: "DELETE" });
}

/** `position` defaults to the item's index among its siblings. A string is
 * sent as is, so Postgres stores a long decimal exactly rather than as the
 * double a JSON number would round it to. */
export type SeedItem = {
  content: string;
  done?: boolean;
  position?: number | string;
  children?: SeedItem[];
};

/** Writes a whole thread in one insert, for specs whose subject is what a
 * tree *looks like* or how its gating behaves rather than how it was built
 * (reply-to-nest has its own spec that builds one through the UI). Ids are
 * minted here so children can name their parent within the same request;
 * Postgres checks the parent_id foreign key at the end of the statement,
 * not row by row. */
export async function seedOffloaderItems(roots: SeedItem[]) {
  const session = loadTestUserSession();
  const rows: object[] = [];
  const walk = (items: SeedItem[], parentId: string | null) =>
    items.forEach((item, position) => {
      const id = randomUUID();
      rows.push({
        id,
        user_id: session.user.id,
        parent_id: parentId,
        content: item.content,
        done: item.done ?? false,
        position: item.position ?? position,
      });
      walk(item.children ?? [], id);
    });
  walk(roots, null);
  await rest(session, "offloader_items", { method: "POST", body: rows });
}

/** Every item's stored `position` as Postgres prints it, keyed by content.
 * Read as text, since a JSON number would round a long decimal to a double. */
export async function storedPositions(): Promise<Record<string, string>> {
  const session = loadTestUserSession();
  const res = await rest(
    session,
    `offloader_items?user_id=eq.${session.user.id}&select=content,position::text`,
    { method: "GET" },
  );
  const rows = (await res.json()) as { content: string; position: string }[];
  return Object.fromEntries(rows.map((r) => [r.content, r.position]));
}

/** The list's indent per tier, in px, as the page draws it: the list
 * panel's `--offloader-indent` custom property. Read rather than copied, so
 * a drag of "one indent" stays one indent if the layout changes. */
export async function indentWidth(page: Page): Promise<number> {
  const value = await page
    .getByRole("region", { name: "List" })
    .evaluate((el) => getComputedStyle(el).getPropertyValue("--offloader-indent"));
  const px = parseFloat(value);
  if (!Number.isFinite(px)) throw new Error(`No --offloader-indent on the list: "${value}"`);
  return px;
}

const dragHandle = (page: Page, content: string) =>
  page.getByRole("button", { name: `Drag ${content}`, exact: true });

/** Picks `from` up by its drag handle with the mouse — the PointerSensor
 * path, not the keyboard one — and moves it until its row sits over `to`'s
 * row, `indents` list indents sideways (fractions allowed), leaving the
 * button held. Pass `to === from` to hold the slot and change only the
 * depth.
 *
 * dnd-kit picks the hovered row by whose centre the dragged row's centre is
 * closest to, and moves the dragged row by exactly the pointer's travel, so
 * lining the two handles up lines the two rows up. Moving onto a row from
 * above lands below it, and from below lands above it. */
export async function dragOver(page: Page, from: string, to: string, indents = 0) {
  const offsetX = indents * (await indentWidth(page));
  const start = await dragHandle(page, from).boundingBox();
  if (!start) throw new Error(`No drag handle for "${from}"`);
  const x = start.x + start.width / 2;
  const y = start.y + start.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  // Past the 4px activation distance, so the drag is live.
  await page.mouse.move(x, y + 6, { steps: 3 });
  // Picking a row up folds its subtree away, moving every row below it, so
  // the target is only measured now.
  const target = await dragHandle(page, to).boundingBox();
  if (!target) throw new Error(`No drag handle for "${to}"`);
  await page.mouse.move(x + offsetX, target.y + target.height / 2, { steps: 12 });
}

/** `dragOver`, then lets go. */
export async function dragRow(page: Page, from: string, to: string, indents = 0) {
  await dragOver(page, from, to, indents);
  await page.mouse.up();
}

/** A phone-sized, touch-enabled viewport, below the `lg` breakpoint where
 * the Offloader's panels become tabs. Spread into `test.use` inside a
 * describe; Playwright won't switch `defaultBrowserType` there, which rules
 * out spreading a whole `devices[...]` entry. */
export const PHONE = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
} as const;

type TouchPoint = { x: number; y: number };

/** Raw touch input over the Chrome DevTools Protocol: Playwright's own
 * touchscreen only taps, and a long press or a two-finger gesture needs
 * held, moving touch points. Chromium turns these into real touch *and*
 * pointer events, so dnd-kit's TouchSensor and the tree's pointer handlers
 * both see them as they would a finger. */
async function touchInput(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", points: TouchPoint[]) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map((p, id) => ({ x: p.x, y: p.y, id })),
    });
  return { send, detach: () => cdp.detach() };
}

const between = (a: TouchPoint, b: TouchPoint, t: number) => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

/** `dragRow` by finger: long-presses `from`'s drag handle until the
 * TouchSensor's 200ms delay picks the row up, slides until its row sits
 * over `to`'s, `indents` list indents sideways, and lifts. */
export async function touchDragRow(page: Page, from: string, to: string, indents = 0) {
  const offsetX = indents * (await indentWidth(page));
  const start = await dragHandle(page, from).boundingBox();
  if (!start) throw new Error(`No drag handle for "${from}"`);
  const origin = { x: start.x + start.width / 2, y: start.y + start.height / 2 };
  const touch = await touchInput(page);
  await touch.send("touchStart", [origin]);
  // Held still, the press becomes a drag once the delay runs out; dnd-kit
  // marks the dragged handle aria-pressed from then on.
  await expect(dragHandle(page, from)).toHaveAttribute("aria-pressed", "true");
  // Picking a row up folds its subtree away, so the target is measured now.
  const target = await dragHandle(page, to).boundingBox();
  if (!target) throw new Error(`No drag handle for "${to}"`);
  const end = { x: origin.x + offsetX, y: target.y + target.height / 2 };
  for (let i = 1; i <= 12; i++) {
    await touch.send("touchMove", [between(origin, end, i / 12)]);
  }
  await touch.send("touchEnd", []);
  await touch.detach();
}

/** Two fingers about `centre`, moving from `fromGap` to `toGap` pixels apart
 * along a horizontal line: a pinch out when `toGap` is the larger. */
export async function pinch(page: Page, centre: TouchPoint, fromGap: number, toGap: number) {
  const fingers = (gap: number): TouchPoint[] => [
    { x: centre.x - gap / 2, y: centre.y },
    { x: centre.x + gap / 2, y: centre.y },
  ];
  const touch = await touchInput(page);
  await touch.send("touchStart", fingers(fromGap));
  for (let i = 1; i <= 10; i++) {
    await touch.send("touchMove", fingers(fromGap + ((toGap - fromGap) * i) / 10));
  }
  await touch.send("touchEnd", []);
  await touch.detach();
}

/** Every node the tree diagram draws, as `[depth, content, parent's
 * content]` (null parent for a root), in drawing order. Depth counts from 1,
 * as `renderedTree`'s does. Content comes from the node's <title>, since its
 * visible label may be truncated. */
export function renderedDiagram(page: Page) {
  return page
    .getByRole("region", { name: "Tree diagram" })
    .locator("[data-node-id]")
    .evaluateAll((els) => {
      const contentOf = new Map(
        els.map((el) => [el.getAttribute("data-node-id"), el.querySelector("title")!.textContent]),
      );
      return els.map((el) => [
        Number(el.getAttribute("data-depth")) + 1,
        contentOf.get(el.getAttribute("data-node-id")),
        contentOf.get(el.getAttribute("data-parent-id")) ?? null,
      ]);
    });
}

/** Every rendered row as `[depth, content]`, in display order. Depth comes
 * from the row's `aria-level` (1 = root); content from its InlineEdit
 * input's value, since item text is never a plain text node. */
export function renderedTree(page: Page) {
  return page
    .locator("li")
    .evaluateAll((els) =>
      els.map((el) => [
        Number(el.getAttribute("aria-level")),
        (el.querySelector("input") as HTMLInputElement).value,
      ]),
    );
}
