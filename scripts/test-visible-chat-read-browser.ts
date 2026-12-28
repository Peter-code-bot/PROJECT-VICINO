/** useVisibleChatRead in Chrome, with and without the optional `leer` (the
 * receipt of a chat opened as another account). The hook is real; fetch,
 * `leer`, page visibility and the session-data event are synthetic, and every
 * network request is aborted. */
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const esbuild = require(require.resolve("esbuild", { paths: [require.resolve("tsx")] }));
const { chromium } = require("@playwright/test");
const web = fileURLToPath(new URL("../apps/web", import.meta.url));

const source = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useVisibleChatRead } from './hooks/use-visible-chat-read';
const f = window.fixture = { fetches: [], leer: [], invalidated: [], thisValues: [], aborted: 0, pending: [] };
let hidden = false;
Object.defineProperty(document, 'visibilityState', { get: () => hidden ? 'hidden' : 'visible' });
f.hide = (v) => { hidden = v; document.dispatchEvent(new Event('visibilitychange')); };
window.addEventListener('vicino:data-invalidated', (e) => f.invalidated.push(e.detail));
window.fetch = (url, options) => {
  f.fetches.push({ url, body: options.body, credentials: options.credentials, cache: options.cache });
  return new Promise((resolve, reject) => {
    f.pending.push({ resolve: (ok) => resolve({ ok }), reject });
    options.signal.addEventListener('abort', () => { f.aborted++; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
  });
};
function makeLeer(tag) {
  return function (chatId, signal) {
    f.thisValues.push(this && typeof this === 'object' && 'current' in this ? 'ref' : 'not-ref');
    f.leer.push({ tag, chatId, isSignal: signal instanceof AbortSignal });
    return new Promise((resolve, reject) => {
      f.pending.push({ resolve, reject });
      signal.addEventListener('abort', () => { f.aborted++; resolve(false); }, { once: true });
    });
  };
}
f.settle = (value) => { const p = f.pending.shift(); if (!p) throw Error('nothing pending'); if (value === 'throw') p.reject(new Error('boom')); else p.resolve(value); };
function Chat({ id, message, mode, render }) {
  // A new function on every render: the effect must not restart because of it.
  const leer = mode === 'cookie' ? undefined : makeLeer(mode + ':' + render);
  useVisibleChatRead(id, 'synthetic-user', message, leer);
  return <p>{id}:{message}</p>;
}
function App() {
  const [s, set] = useState({ chat: '', message: '', mode: 'leer', render: 0 });
  f.set = (patch) => flushSync(() => set((prev) => ({ ...prev, ...patch, render: prev.render + 1 })));
  return <>{s.chat && <Chat id={s.chat} message={s.message} mode={s.mode} render={s.render} />}<span id="ready">{String(s.render)}</span></>;
}
createRoot(document.getElementById('root')).render(<App />);
`;

interface Estado {
  fetches: Array<{ url: string; body: string; credentials: string; cache: string }>;
  leer: Array<{ tag: string; chatId: string; isSignal: boolean }>;
  invalidated: string[];
  thisValues: string[];
  aborted: number;
  pending: number;
}

interface Herramientas {
  page: any;
  state: () => Promise<Estado>;
  until: (pred: (s: Estado) => boolean, label: string) => Promise<Estado>;
  run: (fn: () => void) => Promise<void>;
}

async function main() {
  const built = await esbuild.build({
    stdin: { contents: source, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic",
    tsconfig: path.join(web, "tsconfig.json"), define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' },
    logLevel: "error",
  });
  const script: string = built.outputFiles[0].text;

  const browser = await chromium.launch({ channel: "chrome", headless: true });
  let passed = 0;
  let failures = 0;

  async function scenario(name: string, body: (tools: Herramientas) => Promise<void>) {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(String(e)));
    await page.route("**/*", (r: any) => r.abort());
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: script });
    await page.waitForSelector("#ready");
    const state = (): Promise<Estado> => page.evaluate(() => {
      const f = (window as any).fixture;
      return { fetches: f.fetches, leer: f.leer, invalidated: f.invalidated, thisValues: f.thisValues, aborted: f.aborted, pending: f.pending.length };
    });
    const until = async (pred: (s: Estado) => boolean, label: string): Promise<Estado> => {
      for (let i = 0; i < 150; i++) { const s = await state(); if (pred(s)) return s; await page.waitForTimeout(20); }
      throw new Error(`timeout waiting for ${label}: ${JSON.stringify(await state())}`);
    };
    const run = (fn: () => void): Promise<void> => page.evaluate(fn);
    try {
      await body({ page, state, until, run });
      assert.deepEqual(errors, [], "page errors");
      passed++;
      console.log(`ok   ${name}`);
    } catch (error) {
      failures++;
      console.log(`FAIL ${name}\n     ${(error as Error).message.split("\n").join("\n     ")}`);
    } finally {
      await page.close();
    }
  }

  try {
    await scenario("leer replaces the cookie request: no fetch, no invalidation, called unbound with a signal", async ({ until, run, state, page }) => {
      await run(() => (window as any).fixture.set({ chat: "chat-a", message: "one", mode: "leer" }));
      let s = await until((x) => x.leer.length === 1, "first leer");
      assert.deepEqual(s.leer[0], { tag: "leer:1", chatId: "chat-a", isSignal: true });
      assert.deepEqual(s.thisValues, ["not-ref"]);
      assert.deepEqual(s.fetches, []);
      await run(() => (window as any).fixture.settle(true));
      await page.waitForTimeout(150);
      s = await state();
      assert.deepEqual(s.invalidated, []);
      assert.deepEqual(s.fetches, []);
      assert.equal(s.leer.length, 1);
    });

    await scenario("coalesces while leer is in flight; a new leer identity does not restart; the latest one sends next", async ({ until, run, state, page }) => {
      await run(() => (window as any).fixture.set({ chat: "chat-a", message: "one", mode: "leer" }));
      await until((x) => x.leer.length === 1, "first leer");
      await run(() => (window as any).fixture.set({ message: "two" }));
      await run(() => (window as any).fixture.set({ message: "three" }));
      await page.waitForTimeout(100);
      let s = await state();
      assert.equal(s.leer.length, 1);
      assert.equal(s.aborted, 0);
      await run(() => (window as any).fixture.settle(true));
      s = await until((x) => x.leer.length === 2, "second leer");
      assert.equal(s.leer[1].tag, "leer:3");
      assert.equal(s.aborted, 0);
      await run(() => (window as any).fixture.settle(true));
      await page.waitForTimeout(150);
      s = await state();
      assert.equal(s.leer.length, 2);
    });

    await scenario("a leer that rejects or returns false does not loop; a foreground event retries", async ({ until, run, state, page }) => {
      await run(() => (window as any).fixture.set({ chat: "chat-a", message: "one", mode: "leer" }));
      await until((x) => x.leer.length === 1, "first leer");
      await run(() => (window as any).fixture.settle("throw"));
      await page.waitForTimeout(150);
      assert.equal((await state()).leer.length, 1);
      await run(() => { (window as any).fixture.hide(true); (window as any).fixture.hide(false); });
      await until((x) => x.leer.length === 2, "retry after foreground");
      await run(() => (window as any).fixture.settle(false));
      await page.waitForTimeout(150);
      assert.equal((await state()).leer.length, 2);
      await run(() => (window as any).fixture.set({ message: "two" }));
      await until((x) => x.leer.length === 3, "retry on new message");
    });

    await scenario("hidden sends nothing; changing chat aborts the signal given to leer", async ({ until, run, state, page }) => {
      await run(() => { (window as any).fixture.hide(true); (window as any).fixture.set({ chat: "chat-a", message: "one", mode: "leer" }); });
      await page.waitForTimeout(100);
      assert.equal((await state()).leer.length, 0);
      await run(() => (window as any).fixture.hide(false));
      await until((x) => x.leer.length === 1, "first leer");
      await run(() => (window as any).fixture.set({ chat: "chat-b" }));
      const s = await until((x) => x.leer.length === 2 && x.aborted === 1, "abort and new chat");
      assert.deepEqual(s.leer.map((x) => x.chatId), ["chat-a", "chat-b"]);
    });

    await scenario("without leer: same cookie request and invalidation as before", async ({ until, run, state, page }) => {
      await run(() => (window as any).fixture.set({ chat: "chat-a", message: "one", mode: "cookie" }));
      let s = await until((x) => x.fetches.length === 1, "cookie fetch");
      assert.deepEqual(s.fetches[0], { url: "/api/chat/read", body: JSON.stringify({ chatId: "chat-a" }), credentials: "same-origin", cache: "no-store" });
      assert.deepEqual(s.leer, []);
      await run(() => (window as any).fixture.settle(true));
      s = await until((x) => x.invalidated.length === 1, "invalidation");
      assert.deepEqual(s.invalidated, ["/api/session/chats"]);
      await run(() => (window as any).fixture.set({ message: "two" }));
      await until((x) => x.fetches.length === 2, "second fetch");
      await run(() => (window as any).fixture.settle(false));
      await page.waitForTimeout(150);
      s = await state();
      assert.deepEqual(s.invalidated, ["/api/session/chats"]);
      assert.equal(s.fetches.length, 2);
    });

    await scenario("switching from leer to no leer mid-flight: the next receipt goes by cookie, without restarting", async ({ until, run, state }) => {
      await run(() => (window as any).fixture.set({ chat: "chat-a", message: "one", mode: "leer" }));
      await until((x) => x.leer.length === 1, "first leer");
      await run(() => (window as any).fixture.set({ message: "two", mode: "cookie" }));
      await run(() => (window as any).fixture.settle(true));
      let s = await until((x) => x.fetches.length === 1, "cookie fetch after switch");
      assert.equal(s.aborted, 0);
      assert.equal(s.leer.length, 1);
      await run(() => (window as any).fixture.settle(true));
      s = await until((x) => x.invalidated.length === 1, "invalidation after switch");
      assert.deepEqual(s.invalidated, ["/api/session/chats"]);
    });
  } finally {
    await browser.close();
  }

  console.log(failures === 0 ? `PASA ${passed}/${passed}: useVisibleChatRead con y sin leer, en Chrome` : `${failures} scenario(s) failed`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
