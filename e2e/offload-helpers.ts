import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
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
}

/** Wipes every offloader_items row for the dedicated e2e test user, so each
 * spec starts from a known-empty state despite running against real
 * Supabase (no separate integration/mock seam for this feature). */
export async function clearOffloaderItems() {
  const session = loadTestUserSession();
  await rest(session, `offloader_items?user_id=eq.${session.user.id}`, { method: "DELETE" });
}

export type SeedItem = { content: string; done?: boolean; children?: SeedItem[] };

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
        position,
      });
      walk(item.children ?? [], id);
    });
  walk(roots, null);
  await rest(session, "offloader_items", { method: "POST", body: rows });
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
