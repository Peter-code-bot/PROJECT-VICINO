/** ChatWindow, hooks, manager and reconciler in Chrome. Synthetic transport only;
 * this does not certify a deployed Supabase/Capacitor session or remote RLS. */
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const esbuild = require(require.resolve("esbuild", { paths: [require.resolve("tsx")] }));
const { chromium, expect } = require("@playwright/test");
const web = fileURLToPath(new URL("../apps/web", import.meta.url));

/** What the older-messages scenarios use of a Playwright route, and of the fixture below. */
interface OlderRoute {
  request(): { postDataJSON(): unknown };
  abort(reason: string): Promise<void>;
  fulfill(answer: { status?: number; json: unknown }): Promise<void>;
}
interface ChatInPage {
  s04: {
    rows: unknown[];
    history: Array<{ emit(table: string, event: string, row: unknown): void }>;
    append(n: number, text: string): unknown;
  };
}

// Real PostgREST query construction runs against this in-memory fetch boundary.
const fixtureSource = `
  import {createClient} from '@supabase/supabase-js';
  export function fixture() {
    const row = (n,text='Mensaje '+n,own=false) => ({
      id:'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),chat_id:'chat',
      autor_id:own?'buyer':'seller',texto:text,attachments:[],
      created_at:'2026-09-25T10:00:'+String(Math.floor(n/100)).padStart(2,'0')+'.'+String(n%100).padStart(6,'0')+'Z',
      leido_por_comprador:false,leido_por_vendedor:false,
    });
    const f={rows:[row(1),row(2)],queries:[],active:[],history:[],pendingSends:[],
      failTable:'',blockTable:'',blocked:[],sales:[],product:null,productRevision:0,
      removed:0,refreshes:0,nextSend:101,autoSubscribe:true,...window.fixtureOptions};
    if(f.initialCount)f.rows=Array.from({length:f.initialCount},(_,i)=>row(i+1));
    f.releaseQueries=()=>{f.blockTable='';for(const resolve of f.blocked.splice(0))resolve();};
    f.append=(n,text,own=false)=>{const m=row(n,text,own);f.rows.push(m);return m;};
    const client=createClient('https://supabase.s04.invalid','synthetic-key',{
      accessToken:async()=>'synthetic-token',global:{fetch:async(input)=>{
        const url=new URL(String(input));f.queries.push(url.toString());
        const table=url.pathname.split('/').at(-1);const responseRows=[...f.rows];
        if(f.blockTable===table)await new Promise(resolve=>f.blocked.push(resolve));
        if(table==='chats'&&f.denyChats)return Response.json(null);
        if(f.failTable===table) return Response.json({message:'synthetic failure'},{status:503});
        if(table==='chats') return Response.json({comprador_id:'buyer',vendedor_id:'seller',deleted_at_comprador:null,deleted_at_vendedor:null,ultimo_producto:f.product,producto_revision:f.productRevision});
        if(table==='sale_confirmations') return Response.json(f.sales);
        if(table==='unidades_de_precio') return Response.json([]);
        if(table!=='messages') throw new Error('Unexpected table '+table);
        let rows=responseRows;
        for(const value of url.searchParams.getAll('created_at')){
          const dot=value.indexOf('.'),op=value.slice(0,dot),date=value.slice(dot+1);
          rows=rows.filter(m=>op==='gte'?m.created_at>=date:op==='lte'?m.created_at<=date:m.created_at>date);
        }
        const or=url.searchParams.get('or');
        if(or){const date=/created_at\\.gt\\.([^,]+)/.exec(or)[1],id=/id\\.gt\\.([^)]*)/.exec(or)[1];
          rows=rows.filter(m=>m.created_at>date||(m.created_at===date&&m.id>id));}
        const ids=url.searchParams.get('id');
        if(ids){const selected=ids.slice(4,-1).split(',');rows=rows.filter(m=>selected.includes(m.id));}
        const desc=url.searchParams.get('order')?.startsWith('created_at.desc');
        rows.sort((a,b)=>(desc?-1:1)*(a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id)));
        const limit=url.searchParams.get('limit');if(limit)rows=rows.slice(0,Number(limit));
        return Response.json(rows);
      }},
    });
    client.channel=topic=>{
      if(f.active.some(c=>c.topic==='realtime:'+topic))throw new Error('Duplicate active topic');
      const callbacks=[];
      const channel={topic:'realtime:'+topic,status:null,
        on(_type,filter,callback){callbacks.push({filter,callback});return channel;},
        subscribe(callback){channel.status=callback;if(f.autoSubscribe)queueMicrotask(()=>callback('SUBSCRIBED'));return channel;},
        emitStatus(status){channel.status(status);},
        emit(table,event,newRow){for(const c of callbacks)if(c.filter.table===table&&(c.filter.event===event||c.filter.event==='*'))c.callback({eventType:event,new:newRow,old:{}});},
      };
      f.active.push(channel);f.history.push(channel);return channel;
    };
    client.getChannels=()=>f.active;
    client.removeChannel=async channel=>{
      const index=f.active.indexOf(channel);if(index>=0)f.active.splice(index,1);
      f.removed++;channel.emitStatus('CLOSED');return 'ok';
    };
    client.realtime.disconnect=()=>{};
    // Los canales no se abren sin el pase de la sesión.
    client.realtime.accessTokenValue='synthetic-session';
    f.status=status=>f.active.at(-1).emitStatus(status);
    f.send=text=>new Promise(resolve=>{
      const m=f.append(f.nextSend++,text,true);f.pendingSends.push({row:m,resolve});
      for(const c of f.active)c.emit('messages','INSERT',m);
    });
    f.finishSend=index=>{const p=f.pendingSends[index];p.resolve({data:{id:p.row.id}});};
    f.failSend=index=>{const p=f.pendingSends[index];f.rows=f.rows.filter(m=>m.id!==p.row.id);p.resolve({error:'No se pudo enviar: fallo sintético'});};
    f.client=client;return f;
  }
`;

async function main() {
  const mocks: Record<string, string> = {
    "s04-fixture": fixtureSource,
    "@/lib/supabase/client": "export const createClient=()=>window.s04.client;",
    "../actions": "export const sendMessage=(_chat,text)=>window.s04.send(text);",
    "@/lib/chat/producto-del-chat": `export const leerCatalogo=async()=>({data:window.s04.catalogProducts??[],sellers:[{id:'seller',nombre:'Vendedor sintético',foto:null}],sellerId:'seller'});
      export const elegirProducto=async()=>{
        const f=window.s04;f.product=f.catalogProducts[0];f.productRevision++;
        return {data:{product:f.product,revision:f.productRevision}};
      };`,
    "next/navigation": `const router={push:()=>{},refresh:()=>window.s04.refreshes++};export const useRouter=()=>router;`,
    "next/link": "import React from 'react';export default function Link(p){return React.createElement('a',p,p.children);}",
    "@/lib/haptics": "export const hapticMedium=()=>{};",
    "@sentry/nextjs": "module.exports=new Proxy({},{get:()=>()=>{}});",
    "@/hooks/use-visible-chat-read": "export const useVisibleChatRead=()=>{};",
    "@/hooks/use-firmas-adjuntos": "export const useFirmasAdjuntos=()=>new Map();",
    // S04-A owns message/sales transport. The operation store and drawer have
    // separate actual-component coverage in test-venta-chat-ui.ts.
    "@/hooks/use-chat-operations": `const refresh=async()=>true,loadMore=async()=>{},reveal=()=>{},anotarCambio=()=>{};
      export function useChatOperations(_chat,_ids,_restoration,enabled=true){
        // Only mirror sale IDs actually delivered by ChatWindow's real sales
        // reconciler. Reading all fixture rows would hide lost/late snapshots.
        const delivered=new Set(_ids);
        const rows=enabled?window.s04.sales.filter(s=>delivered.has(s.id)).map(s=>({...s,intentMessageId:null,saleId:s.id})):[];
        return {operations:rows,history:rows,ready:enabled,error:null,nextCursor:null,loadingMore:false,
          refresh,loadMore,reveal,anotarCambio,mutate:async()=>false,isPending:()=>false,errorFor:()=>undefined};
      }`,
    "@/components/moderation/report-menu-button": "export const ReportMenuButton=()=>null;",
    "@/components/ui/user-avatar": "export const UserAvatar=()=>null;",
    "./chat-sales-history-drawer": `import React from 'react';export const ChatSalesHistoryDrawer=p=>p.open?
      React.createElement('div',{'data-transport-history':true},
        React.createElement('button',{onClick:p.onClose},'Cerrar historial'),
        ...p.model.history.map(s=>React.createElement('div',{key:s.id,'data-sale-id':s.id},'Venta '+s.id))):null;`,
    "./sale-confirmation-form": `import React from 'react';export const olvidarVentasEnDuda=()=>{};export const SaleConfirmationForm=p=>React.createElement('button',{
      onClick:()=>{window.s04.sales=[{id:'created-sale',status:'pending_confirmation',created_at:'2026-09-25T10:00:01Z'}];p.onCreated();p.onClose();}
    },'Crear venta sintética');`,
    "./message-photos": "export const MessagePhotos=()=>null;",
    "./photo-tray": "export const PhotoPickerButton=()=>null;export const PhotoTray=()=>null;export const admitirFotos=()=>({fotos:[],aviso:''});",
    "@/lib/chat/attachments": "export const CHAT_BUCKET='synthetic';export const leerAdjuntos=()=>[];export const subirAdjuntos=async()=>[];",
  };
  const bundle = await esbuild.build({
    stdin: { contents: `import React from 'react';import {createRoot} from 'react-dom/client';
      import {fixture} from 's04-fixture';import {ChatWindow} from './app/(marketplace)/chat/[id]/chat-window';
      window.s04=fixture();const root=createRoot(document.getElementById('root'));window.s04.unmount=()=>root.unmount();
      window.s04.render=(identity='buyer')=>root.render(React.createElement(ChatWindow,{key:identity,chatId:'chat',currentUserId:identity,isBuyer:true,
        otherUser:{id:'seller',nombre:'Vendedor sintético',foto:null,trust_level:'new'},product:null,
        initialMessages:window.s04.rows.slice(0,window.s04.initialCount??1),initialSaleConfirmations:window.s04.initialSales??[],productRevision:0,deletedAt:null,hayProductosDisponibles:window.s04.availableProducts??null}));window.s04.render();`,
      resolveDir: web, loader: "tsx" },
    bundle: true, platform: "browser", format: "iife", write: false, jsx: "automatic",
    tsconfig: path.join(web, "tsconfig.json"), define: { "process.env": "{}", "process.env.NODE_ENV": '"development"' },
    plugins: [{ name: "synthetic-boundaries", setup(build: any) {
      build.onResolve({ filter: /.*/ }, (args: any) => Object.hasOwn(mocks, args.path) ? { path: args.path, namespace: "mock" } : undefined);
      build.onLoad({ filter: /.*/, namespace: "mock" }, (args: any) => ({ contents: mocks[args.path], loader: "js", resolveDir: web }));
    } }],
  });
  if (process.argv.includes("--serve-fixture")) {
    const port = Number(process.env.S04_FIXTURE_PORT ?? 4181);
    const html = `<!doctype html><html lang="es"><meta charset="utf-8"><title>ChatWindow - fixture sintético</title>
      <style>body{font-family:Arial,sans-serif;max-width:760px;margin:20px auto;background:#f5f7f6}button,input{font:inherit;padding:10px;margin:4px}button{cursor:pointer}#controls{border:1px solid #ccc;padding:12px;background:white}#root{padding:16px;background:white}[data-message-id]{padding:8px;margin:4px;background:#e8f5ec;border-radius:12px}[role=status]{padding:10px;background:#fff1c2}a{color:#146a3c}svg{width:20px;height:20px}img{max-width:80px}</style>
      <h1>ChatWindow - transporte sintético</h1><p>Prueba local; no certifica sesiones reales ni RLS.</p>
      <div id="controls"><button onclick="salesFailure()">Simular ventas 503</button><button onclick="liveFailure()">Simular WS caído</button><button onclick="recoverFixture()">Restaurar transporte</button></div><div id="root"></div>
      <script src="/fixture.js"></script><script>
      function salesFailure(){const f=window.s04;f.failTable='sale_confirmations';f.append(f.nextSend++,'Mensaje HTTP con ventas fallidas');window.dispatchEvent(new Event('focus'));}
      function liveFailure(){const f=window.s04;f.autoSubscribe=false;f.status('CHANNEL_ERROR');f.append(f.nextSend++,'Mensaje HTTP con WS caído');window.dispatchEvent(new Event('focus'));}
      function recoverFixture(){const f=window.s04;f.failTable='';f.autoSubscribe=true;f.status('SUBSCRIBED');window.dispatchEvent(new Event('focus'));}
      </script></html>`;
    const server = createServer((request, response) => {
      if (request.url === "/fixture.js") { response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" }); response.end(bundle.outputFiles[0].text); }
      else if (request.url === "/" || request.url === "/chat/chat") { response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); response.end(html); }
      else { response.writeHead(404); response.end(); }
    });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
    console.log(`Fixture sintético disponible en http://127.0.0.1:${port}; sin servicios remotos.`);
    return;
  }
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  let passed = 0;
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 375, height: 812 }]) {
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      const errors: string[] = [], unexpectedNetwork: string[] = [];
      page.on("pageerror", (error: Error) => { errors.push(error.message); console.error(`Chrome ${viewport.width}: ${error.message}`); });
      await page.route("**/*", async (route: any) => {
        if (route.request().isNavigationRequest() && new URL(route.request().url()).origin === "https://s04.invalid") {
          await route.fulfill({ contentType: "text/html", body: '<!doctype html><html><body><div id="root"></div></body></html>' });
        } else { unexpectedNetwork.push(route.request().url()); await route.abort(); }
      });
      // The messages before the ones on screen have their own route: the real client asks for them, and each scenario answers.
      let answerOlder = async (_route: OlderRoute): Promise<void> => { throw new Error("Unexpected request for older messages"); };
      await page.route("**/api/segundo-plano/getMessagesBefore", (route: OlderRoute) => answerOlder(route));
      const olderRow = (n: number, texto: string) => ({ id: `older-${n}`, chat_id: "chat", autor_id: "seller", texto, attachments: [],
        created_at: `2026-09-25T09:00:0${n}.000000Z`, leido_por_comprador: false, leido_por_vendedor: false });
      async function mount(options: Record<string, unknown> = {}, ready = true, css = "") {
        await page.goto("https://s04.invalid/chat/chat");
        if (css) await page.addStyleTag({ content: css });
        await page.evaluate((value: typeof options) => { (window as any).fixtureOptions = value; }, options);
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        if (!ready) return;
        await expect(page.locator("[data-message-id]")).toHaveCount(2);
        await expect(page.getByRole("status")).toHaveCount(0);
        await page.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); const f=(window as any).s04; f.initialSaleQueries=f.queries.filter((url: string)=>url.includes("/sale_confirmations?")).length; });
      }
      async function channelCount() { return page.evaluate(() => (window as any).s04.history.length); }
      async function pending() { await expect(page.getByRole("status")).toContainText("Conexi\u00f3n en vivo pendiente."); }
      async function synced() { await expect(page.getByRole("status")).toHaveCount(0); }
      async function observeStatuses() {
        await page.evaluate(() => {
          const f = (window as any).s04;
          f.statuses = [];
          f.statusObserver = new MutationObserver(() => {
            for (const node of document.querySelectorAll('[role="status"]')) f.statuses.push(node.textContent);
          });
          f.statusObserver.observe(document.getElementById("root"), { childList: true, subtree: true, characterData: true });
        });
      }
      async function send(text: string) {
        await page.getByPlaceholder("Escribe un mensaje...").fill(text);
        await page.getByPlaceholder("Escribe un mensaje...").press("Enter");
      }
      async function blocked() {
        await expect.poll(() => page.evaluate(() => (window as any).s04.blocked.length)).toBe(1);
      }
      async function releaseQueries() {
        await page.evaluate(() => { (window as any).s04.releaseQueries(); });
      }
      async function noStatusWasShown() {
        await synced();
        assert.deepEqual(await page.evaluate(() => (window as any).s04.statuses), [], "Healthy synchronization must never announce recovery, including transient renders");
      }

      const beforeViewport = passed;
      await mount();
      assert.equal(await channelCount(), 1);
      assert.ok(await page.evaluate(() => (window as any).s04.queries.length >= 4));
      passed++;

      // Preserve PR68: a chat with no available products still sends normally.
      await mount({ availableProducts: false });
      await expect(page.getByRole("button", { name: "Confirmar venta", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Elegir producto", exact: true })).toHaveCount(0);
      await send("Chat sin catálogo disponible");
      await page.evaluate(() => { (window as any).s04.finishSend(0); });
      await synced();
      await expect(page.getByText("Chat sin catálogo disponible", { exact: true })).toHaveCount(1);
      passed++;

      // Healthy sends still reconcile. Delay the actual query to expose the old
      // transient recovering render, instead of checking only the final DOM.
      await mount();
      await observeStatuses();
      await send("Envío sano");
      await page.evaluate(() => { const f = (window as any).s04; f.blockTable = "chats"; f.finishSend(0); });
      await blocked();
      await expect(page.locator('[data-message-id^="temp-"]')).toHaveCount(0);
      await page.evaluate(() => {
        const f = (window as any).s04;
        // Leave the HTTP snapshot stale: the live read receipt must win.
        f.active[0].emit("messages", "UPDATE", { ...f.pendingSends[0].row, leido_por_vendedor: true });
      });
      await expect(page.locator('[data-message-id]').filter({ hasText: "Envío sano" }).locator(".lucide-check-check")).toHaveCount(1);
      await noStatusWasShown();
      await releaseQueries();
      await expect.poll(() => page.evaluate(() => { const f=(window as any).s04; return f.queries.filter((url: string) => url.includes("/sale_confirmations?")).length-f.initialSaleQueries; })).toBe(1);
      await noStatusWasShown();
      await expect(page.getByText("Envío sano", { exact: true })).toHaveCount(1);
      await expect(page.locator('[data-message-id]').filter({ hasText: "Envío sano" }).locator(".lucide-check-check")).toHaveCount(1);
      assert.equal(await channelCount(), 1);
      passed++;

      // Chat/product/sales UPDATEs are routine snapshots. A signal received
      // during a query must run again and keep read receipts received meanwhile.
      await mount();
      await observeStatuses();
      await page.evaluate(() => {
        const f = (window as any).s04;
        f.blockTable = "chats";
        f.product = { id: "product", titulo: "Producto actualizado", precio: 10, modo_precio: "fixed", imagen_principal: null, creador_id: "seller", estatus: "disponible", is_hidden: false };
        f.productRevision = 1;
        f.active[0].emit("chats", "UPDATE", {});
      });
      await blocked();
      await page.evaluate(() => {
        const f = (window as any).s04;
        const receipt = { ...f.rows[0], leido_por_comprador: true };
        f.rows[0] = receipt;
        f.active[0].emit("messages", "UPDATE", receipt);
        f.sales = [{ id: "sale", status: "pending_confirmation", created_at: "2026-09-25T10:00:01Z" }];
        f.active[0].emit("sale_confirmations", "INSERT", f.sales[0]);
      });
      await noStatusWasShown();
      await releaseQueries();
      await expect(page.getByText("Producto actualizado", { exact: true }).first()).toBeVisible();
      // The header now opens the existing operation rather than disappearing.
      await expect(page.getByRole("button", { name: "Confirmar venta", exact: true })).toBeEnabled();
      await expect.poll(() => page.evaluate(() => { const f=(window as any).s04; return f.queries.filter((url: string) => url.includes("/sale_confirmations?")).length-f.initialSaleQueries; })).toBe(2);
      await noStatusWasShown();
      assert.equal(await channelCount(), 1);
      passed++;

      // Successful local callbacks use the same silent path as Realtime events.
      await mount();
      await page.evaluate(() => {
        (window as any).s04.catalogProducts = [{ id: "product", titulo: "Producto elegido", precio: 20, modo_precio: "fixed", imagen_principal: null, creador_id: "seller", estatus: "disponible", is_hidden: false }];
      });
      await page.getByRole("button", { name: "Elegir producto", exact: true }).click();
      await page.getByRole("combobox").selectOption("product");
      await observeStatuses();
      await page.evaluate(() => { (window as any).s04.blockTable = "chats"; });
      await page.getByRole("button", { name: "Aplicar producto", exact: true }).click();
      await blocked();
      await noStatusWasShown();
      await releaseQueries();
      await expect.poll(() => page.evaluate(() => { const f=(window as any).s04; return f.queries.filter((url: string) => url.includes("/sale_confirmations?")).length-f.initialSaleQueries; })).toBe(1);
      await noStatusWasShown();
      await page.getByRole("button", { name: "Confirmar venta", exact: true }).click();
      await page.evaluate(() => { (window as any).s04.blockTable = "chats"; });
      await page.getByRole("button", { name: "Crear venta sintética", exact: true }).click();
      await blocked();
      await noStatusWasShown();
      await releaseQueries();
      await expect.poll(() => page.evaluate(() => { const f=(window as any).s04; return f.queries.filter((url: string) => url.includes("/sale_confirmations?")).length-f.initialSaleQueries; })).toBe(2);
      await expect(page.getByRole("button", { name: "Crear venta sintética", exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: "Confirmar venta", exact: true }).click();
      await expect(page.locator('[data-sale-id="created-sale"]')).toHaveCount(1);
      await page.getByRole("button", { name: "Cerrar historial", exact: true }).click();
      await noStatusWasShown();
      passed++;

      // Identical concurrent sends, own echoes and out-of-order ACKs retain
      // their UUIDs while the first silent reconciliation is still in flight.
      await mount();
      await observeStatuses();
      await send("Concurrente sano");
      await send("Concurrente sano");
      await expect.poll(() => page.evaluate(() => (window as any).s04.pendingSends.length)).toBe(2);
      await page.evaluate(() => { const f = (window as any).s04; f.blockTable = "chats"; f.finishSend(1); });
      await blocked();
      await noStatusWasShown();
      await releaseQueries();
      await expect.poll(() => page.evaluate(() => { const f=(window as any).s04; return f.queries.filter((url: string) => url.includes("/sale_confirmations?")).length-f.initialSaleQueries; })).toBe(1);
      await expect(page.locator('[data-message-id^="temp-"]')).toHaveCount(1);
      await noStatusWasShown();
      await page.evaluate(() => { (window as any).s04.finishSend(0); });
      await expect(page.locator('[data-message-id^="temp-"]')).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => { const f=(window as any).s04; return f.queries.filter((url: string) => url.includes("/sale_confirmations?")).length-f.initialSaleQueries; })).toBe(2);
      await noStatusWasShown();
      await expect(page.getByText("Concurrente sano", { exact: true })).toHaveCount(2);
      const healthyIds = await page.locator("[data-message-id]").evaluateAll((nodes: HTMLElement[]) => nodes.map(node => node.dataset.messageId));
      assert.equal(healthyIds.length, new Set(healthyIds).size);
      passed++;

      // A send failure keeps its actual error and its bubble, with a retry that
      // sends just that message; unlike healthy ACKs it opens a visible recovery
      // until its read finishes.
      await mount();
      await send("Sobrevive al error");
      await send("Envío fallido");
      await page.evaluate(() => { const f = (window as any).s04; f.blockTable = "chats"; f.failSend(1); });
      await blocked();
      await expect(page.getByRole("status")).toContainText("Actualizando mensajes\u2026");
      await expect(page.getByText("No se pudo enviar: fallo sintético", { exact: true })).toBeVisible();
      await expect(page.getByText("No se envió", { exact: true })).toHaveCount(1);
      await expect(page.getByText("Enviando…", { exact: true })).toHaveCount(1);
      await expect(page.getByText("Envío fallido", { exact: true })).toHaveCount(1);
      await expect(page.getByText("Sobrevive al error", { exact: true })).toHaveCount(1);
      await page.evaluate(() => { (window as any).s04.finishSend(0); });
      await releaseQueries();
      await synced();
      await expect(page.locator('[data-message-id^="temp-"]')).toHaveCount(1);
      await expect(page.getByText("Sobrevive al error", { exact: true })).toHaveCount(1);
      const retry = page.getByRole("button", { name: "Reintentar", exact: true });
      await retry.click();
      await expect.poll(() => page.evaluate(() => (window as any).s04.pendingSends.length)).toBe(3);
      await page.evaluate(() => { (window as any).s04.finishSend(2); });
      await expect(page.locator('[data-message-id^="temp-"]')).toHaveCount(0);
      await expect(page.getByText("Envío fallido", { exact: true })).toHaveCount(1);
      passed++;

      // A healthy focus during silent work coalesces another HTTP pass without
      // announcing an incident that has not occurred.
      await mount();
      await send("Sincronización antes de reconectar");
      await page.evaluate(() => { const f = (window as any).s04; f.blockTable = "chats"; f.finishSend(0); });
      await blocked();
      await page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
      await synced();
      await releaseQueries();
      await synced();
      await expect.poll(() => page.evaluate(() => { const f=(window as any).s04; return f.queries.filter((url: string) => url.includes("/sale_confirmations?")).length-f.initialSaleQueries; })).toBe(2);
      await expect(page.getByText("Sincronización antes de reconectar", { exact: true })).toHaveCount(1);
      passed++;

      for (const status of ["CLOSED", "TIMED_OUT"]) {
        await mount();
        await page.evaluate((value: string) => { const f = (window as any).s04; f.append(3, "Recuperado tras cierre"); f.status(value); }, status);
        await pending();
        await page.getByRole("button", { name: "Reintentar", exact: true }).click();
        await expect.poll(channelCount).toBe(2);
        await synced();
        await expect(page.getByText("Recuperado tras cierre", { exact: true })).toHaveCount(1);
        assert.equal(await page.evaluate(() => (window as any).s04.active.length), 1);
        // Obsolete callbacks must never insert into the new generation.
        await page.evaluate(() => { const f = (window as any).s04; f.history[0].emit("messages", "INSERT", { ...f.rows[0], id: "stale", texto: "Eco obsoleto" }); });
        await expect(page.getByText("Eco obsoleto", { exact: true })).toHaveCount(0);
        passed++;
      }

      await mount();
      await page.evaluate(() => { const f = (window as any).s04; f.append(3, "Recuperado al volver online"); f.status("CLOSED"); window.dispatchEvent(new Event("online")); });
      await expect.poll(channelCount).toBe(2);
      await synced();
      await expect(page.getByText("Recuperado al volver online", { exact: true })).toHaveCount(1);
      passed++;

      await mount();
      await page.evaluate(() => { const f = (window as any).s04; f.append(3, "Recuperado al enfocar"); window.dispatchEvent(new Event("focus")); });
      await expect(page.getByText("Recuperado al enfocar", { exact: true })).toHaveCount(1);
      await synced();
      assert.equal(await channelCount(), 1, "Healthy focus must reconcile without replacing a subscribed channel");
      passed++;

      // Sales failures are independent: HTTP messages commit immediately and
      // the sales warning preserves data while disabling new confirmations.
      await mount();
      await page.evaluate(() => { const f = (window as any).s04; f.failTable = "sale_confirmations"; f.append(3, "Visible aunque fallen ventas"); window.dispatchEvent(new Event("focus")); });
      await expect(page.getByText("Visible aunque fallen ventas", { exact: true })).toHaveCount(1);
      await expect(page.getByRole("status")).toContainText("No se pudieron actualizar las confirmaciones.");
      await expect(page.getByRole("status")).not.toContainText("No se pudieron actualizar los mensajes.");
      // The persistent header remains available; no new-sale submit is mounted
      // while the deferred sales snapshot is unavailable.
      await expect(page.getByRole("button", { name: "Confirmar venta", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Crear venta sintética", exact: true })).toHaveCount(0);
      await page.evaluate(() => { (window as any).s04.failTable = ""; });
      await page.getByRole("button", { name: "Reintentar", exact: true }).click();
      await synced();
      passed++;

      // A slow sales query preserves existing cards and never delays messages.
      const sale = { id: "saved-sale", buyer_id: "buyer", seller_id: "seller", status: "pending_confirmation", created_at: "2026-09-25T10:00:01Z" };
      await mount({ blockTable: "sale_confirmations", initialSales: [sale], sales: [sale] });
      await blocked();
      await page.getByRole("button", { name: "Abrir historial de ventas del chat", exact: true }).click();
      await expect(page.locator('[data-sale-id="saved-sale"]')).toHaveCount(1);
      await page.evaluate(() => { const f=(window as any).s04; f.append(3,"Mensajes antes de ventas"); window.dispatchEvent(new Event("focus")); });
      await expect(page.getByText("Mensajes antes de ventas", { exact: true })).toHaveCount(1);
      await expect(page.locator('[data-sale-id="saved-sale"]')).toHaveCount(1);
      await page.evaluate(() => { (window as any).s04.failTable="sale_confirmations"; });
      await releaseQueries();
      await expect(page.getByRole("status")).toContainText("No se pudieron actualizar las confirmaciones.");
      await expect(page.locator('[data-sale-id="saved-sale"]')).toHaveCount(1);
      // Sales retry is independent even when the messages endpoint now fails.
      await page.evaluate(() => { (window as any).s04.failTable="messages"; });
      await page.getByRole("button", { name: "Reintentar", exact: true }).click();
      await expect(page.getByText(/No se pudieron actualizar las confirmaciones/)).toHaveCount(0);
      await expect(page.locator('[data-sale-id="saved-sale"]')).toHaveCount(1);
      await page.getByRole("button", { name: "Cerrar historial", exact: true }).click();
      passed++;

      // HTTP starts without SUBSCRIBED and cannot certify live connectivity.
      await mount({ autoSubscribe: false });
      await page.evaluate(() => { const f=(window as any).s04; f.status("CHANNEL_ERROR"); f.append(3,"HTTP sin suscripción"); });
      await page.getByRole("button", { name: "Reintentar", exact: true }).click();
      await expect(page.getByText("HTTP sin suscripción", { exact: true })).toHaveCount(1);
      await expect(page.getByRole("status")).toContainText("Conexión en vivo pendiente. Puedes enviar mensajes y reintentar.");
      await send("Se permite enviar sin WS");
      await page.evaluate(() => { (window as any).s04.finishSend(0); });
      await expect(page.getByText("Se permite enviar sin WS", { exact: true })).toHaveCount(1);
      await expect(page.getByRole("status")).toContainText("Conexión en vivo pendiente.");
      passed++;

      // Replacing a channel preserves valid mount-owned HTTP work; obsolete
      // WS echoes remain fenced by their generation.
      await mount();
      await page.evaluate(() => { const f=(window as any).s04; f.autoSubscribe=false; f.blockTable="messages"; f.append(3,"HTTP de generación anterior"); window.dispatchEvent(new Event("focus")); });
      await blocked();
      await page.evaluate(() => { (window as any).s04.status("CHANNEL_ERROR"); });
      await page.getByRole("button", { name: "Reintentar", exact: true }).click();
      await expect.poll(channelCount).toBe(2);
      await page.evaluate(() => { const f=(window as any).s04; f.history[0].emit("messages","INSERT",{...f.rows[0],id:"stale",texto:"Eco obsoleto lento"}); });
      await releaseQueries();
      await expect(page.getByText("HTTP de generación anterior", { exact: true })).toHaveCount(1);
      await expect(page.getByText("Eco obsoleto lento", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("status")).toContainText("Conexión en vivo pendiente.");
      passed++;

      // A duplicate SUBSCRIBED must leave a failed HTTP retry scheduled.
      await mount();
      await page.clock.install();
      await page.evaluate(() => { const f=(window as any).s04; f.failTable="messages"; window.dispatchEvent(new Event("focus")); });
      await expect(page.getByRole("status")).toContainText("No se pudieron actualizar los mensajes.");
      await page.evaluate(() => { const f=(window as any).s04; f.failTable=""; f.append(3,"Recuperado por retry HTTP"); f.status("SUBSCRIBED"); f.status("SUBSCRIBED"); });
      await page.clock.runFor(1100);
      await expect(page.getByText("Recuperado por retry HTTP", { exact: true })).toHaveCount(1);
      await synced();
      assert.equal(await channelCount(),1);
      await page.clock.resume();
      passed++;

      // Con poca señal no llega «online» ni «focus». Los mensajes, ya sin sus tres intentos cortos, y las ventas, que no
      // los tienen, se siguen pidiendo solos.
      for (const [tabla, fallan, regresan] of [["messages", 16, 31], ["sale_confirmations", 2, 5]] as const) {
        const pasan = async (segundos: number) => { for (let s = 0; s < segundos; s++) await page.clock.runFor(1_000); };
        await mount();
        await page.evaluate((que: string) => { const f=(window as any).s04; f.failTable=que; window.dispatchEvent(new Event("focus")); }, tabla);
        await expect(page.getByRole("button", { name: "Reintentar", exact: true })).toBeVisible();
        await pasan(fallan);
        await expect(page.getByRole("button", { name: "Reintentar", exact: true })).toBeVisible();
        await page.evaluate(() => { (window as any).s04.failTable=""; });
        await pasan(regresan);
        await synced();
        passed++;
      }

      // A denied authorization fences outstanding sales and all WS callbacks.
      await mount({ blockTable: "sale_confirmations", initialSales: [sale], sales: [sale] });
      await blocked();
      await page.getByRole("button", { name: "Abrir historial de ventas del chat", exact: true }).click();
      await expect(page.locator('[data-sale-id="saved-sale"]')).toHaveCount(1);
      await page.evaluate(() => { const f=(window as any).s04; f.denyChats=true; window.dispatchEvent(new Event("focus")); });
      await expect(page.getByRole("status").filter({hasText:"Esta conversaci\u00f3n ya no est\u00e1 disponible para tu cuenta."})).toHaveCount(1);
      await releaseQueries();
      await page.evaluate(() => { const f=(window as any).s04; f.history[0].emit("messages","INSERT",{...f.rows[0],id:"denied-echo",texto:"Eco tras denegaci?n"}); f.history[0].emit("sale_confirmations","INSERT",f.sales[0]); });
      await page.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
      await expect(page.locator('[data-transport-history]')).toHaveCount(0);
      await expect(page.locator('[data-sale-id]')).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Confirmar venta", exact: true })).toBeDisabled();
      await expect(page.getByText("Eco tras denegaci?n",{exact:true})).toHaveCount(0);
      await expect(page.getByPlaceholder("Escribe un mensaje...")).toBeDisabled();
      passed++;

      // A late pagination action cannot restore history after denied access.
      let releaseOlder: (() => void) | undefined;
      answerOlder = async (route) => {
        await new Promise<void>((resolve) => { releaseOlder = resolve; });
        await route.fulfill({ json: { items: [olderRow(1, "Historial tardio descartado")], nextCursor: null } });
      };
      await mount({ initialCount: 50 }, false);
      await expect.poll(() => releaseOlder !== undefined).toBe(true);
      await page.evaluate(() => { const f=(window as any).s04; f.denyChats=true; window.dispatchEvent(new Event("focus")); });
      await expect(page.getByRole("status").filter({hasText:"Esta conversaci\u00f3n ya no est\u00e1 disponible para tu cuenta."})).toHaveCount(1);
      const olderAnswer = page.waitForResponse("**/api/segundo-plano/getMessagesBefore");
      releaseOlder?.();
      await (await olderAnswer).finished();
      await page.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
      await expect(page.getByText("Historial tardio descartado",{exact:true})).toHaveCount(0);
      passed++;

      // When the older ones fail, it says so and they are not asked for again until the person scrolls back up or, being
      // already at the top, taps the button. Nothing that is being read moves meanwhile, nor when they finally arrive, and
      // none shows up twice. There is no scroll anchoring here, as in Safari.
      const SIGNED_OUT = "Tu sesión se cerró. Entra otra vez para continuar.";
      const askedOlder: unknown[] = [];
      let alreadyShown: unknown;
      let bringOlder: (() => void) | undefined;
      answerOlder = async (route) => {
        askedOlder.push(route.request().postDataJSON());
        if (askedOlder.length === 1) return route.abort("timedout");
        if (askedOlder.length === 2) return route.fulfill({ status: 404, json: {} });
        if (askedOlder.length === 3) return route.fulfill({ json: { items: [], nextCursor: null, error: SIGNED_OUT } });
        if (askedOlder.length === 4) return route.fulfill({ json: { items: [alreadyShown], nextCursor: "2026-09-25T09:30:00.000000Z" } });
        await new Promise<void>((resolve) => { bringOlder = resolve; });
        await route.fulfill({ json: { items: [olderRow(1, "Anterior 1"), olderRow(2, "Anterior 2")], nextCursor: null } });
      };
      await mount({ initialCount: 50 }, false, ".overflow-y-auto{position:relative;height:300px;overflow-y:auto;overflow-anchor:none}");
      alreadyShown = await page.evaluate(() => (window as unknown as ChatInPage).s04.rows[0]);
      const list = page.locator(".overflow-y-auto").filter({ has: page.locator("[data-message-id]") });
      const settled = () => page.evaluate(async () => { for (let n = 0; n < 4; n++) await new Promise(requestAnimationFrame); });
      const scrollTo = async (top: number) => { await list.evaluate((node: HTMLElement, value: number) => { node.scrollTop = value; }, top); await settled(); };
      const topOf = (text: string) => page.getByText(text, { exact: true }).evaluate((node: HTMLElement) =>
        Math.round(node.getBoundingClientRect().top - node.closest(".overflow-y-auto")!.getBoundingClientRect().top));
      const arrives = async (n: number, reading: string) => {
        const before = await topOf(reading);
        await page.evaluate((at: number) => { const f = (window as unknown as ChatInPage).s04; f.history[0]?.emit("messages", "INSERT", f.append(at, `Llega ${at}`)); }, n);
        await expect(page.getByText(`Llega ${n}`, { exact: true })).toHaveCount(1);
        await settled();
        assert.equal(await topOf(reading), before, `message ${n} does not move what is being read`);
      };
      await expect.poll(() => list.evaluate((node: HTMLElement) => node.scrollTop)).toBeGreaterThan(200);
      assert.deepEqual(askedOlder, [], "nothing is asked for while the first message is out of sight");
      /** The only button is the one that helps: asking again does nothing for an outdated page or a closed session. */
      const failed = async (times: number, said: string, helps: string) => {
        await expect(page.getByText(said)).toBeVisible();
        for (const name of ["Reintentar", "Actualizar", "Entrar"]) {
          await expect(list.getByRole("button", { name, exact: true })).toHaveCount(name === helps ? 1 : 0);
        }
        await settled();
        assert.equal(askedOlder.length, times, "what failed is asked for once, not over and over");
      };
      await scrollTo(0);
      await failed(1, "No se pudo cargar más contenido", "Reintentar");
      await list.getByRole("button", { name: "Reintentar", exact: true }).click();
      await failed(2, "VICINO se actualizó y esta página es de la versión anterior.", "Actualizar");
      await scrollTo(200);
      await arrives(61, "Mensaje 25");
      await scrollTo(0);
      await failed(3, SIGNED_OUT, "Entrar");
      await scrollTo(200);
      await arrives(62, "Mensaje 25");
      await scrollTo(0);
      await expect.poll(() => bringOlder !== undefined).toBe(true);
      await settled();
      await arrives(63, "Mensaje 1");
      await scrollTo(100);
      const reading = await topOf("Mensaje 25");
      bringOlder?.();
      await expect(page.getByText("Anterior 1", { exact: true })).toHaveCount(1);
      await settled();
      assert.equal(await topOf("Mensaje 25"), reading, "the older ones go on top without moving what is being read");
      assert.deepEqual(askedOlder, [...Array(4).fill("2026-09-25T10:00:00.000001Z"), "2026-09-25T09:30:00.000000Z"].map((cursor) => ["chat", cursor, 30]));
      await expect(page.locator("[data-message-id]")).toHaveCount(55);
      passed++;

      // Unmount and identity replacement discard late HTTP responses.
      for (const identityChange of [false, true]) {
        await mount();
        await page.evaluate(() => { const f=(window as any).s04; f.blockTable="messages"; f.append(3,"Respuesta descartada"); window.dispatchEvent(new Event("focus")); });
        await blocked();
        await page.evaluate((change: boolean) => { const f=(window as any).s04; if(change) { f.rows=[f.rows[0]]; f.render("replacement-buyer"); } else f.unmount(); }, identityChange);
        await expect.poll(() => page.evaluate(() => (window as any).s04.active.length)).toBe(identityChange ? 1 : 0);
        await releaseQueries();
        await page.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
        await expect(page.getByText("Respuesta descartada", { exact: true })).toHaveCount(0);
        if (!identityChange) await expect(page.locator("#root")).toBeEmpty();
        passed++;
      }

      await mount();
      for (let n = 0; n < 2; n++) {
        await page.getByPlaceholder("Escribe un mensaje...").fill("Mensaje simultáneo");
        await page.getByPlaceholder("Escribe un mensaje...").press("Enter");
      }
      await expect.poll(() => page.evaluate(() => (window as any).s04.pendingSends.length)).toBe(2);
      await expect(page.getByText("Mensaje simultáneo", { exact: true })).toHaveCount(2);
      await page.evaluate(() => { (window as any).s04.status("CLOSED"); });
      await pending();
      await page.getByRole("button", { name: "Reintentar", exact: true }).click();
      await expect.poll(channelCount).toBe(2);
      await expect(page.getByRole("status")).toContainText("No se pudieron actualizar los mensajes."); // Final UUIDs still pending.
      await expect(page.getByText("Mensaje simultáneo", { exact: true })).toHaveCount(2);
      await page.evaluate(() => { (window as any).s04.finishSend(1); });
      await expect(page.locator('[data-message-id^="temp-"]')).toHaveCount(1);
      await page.evaluate(() => { (window as any).s04.finishSend(0); });
      await synced();
      await expect(page.locator('[data-message-id^="temp-"]')).toHaveCount(0);
      await expect(page.getByText("Mensaje simultáneo", { exact: true })).toHaveCount(2);
      const ids = await page.locator("[data-message-id]").evaluateAll((nodes: HTMLElement[]) => nodes.map(node => node.dataset.messageId));
      assert.equal(ids.length, new Set(ids).size);
      passed++;

      await page.evaluate(() => { (window as any).s04.unmount(); });
      await expect.poll(() => page.evaluate(() => (window as any).s04.active.length)).toBe(0);
      const afterUnmount = await channelCount();
      await page.evaluate(() => { window.dispatchEvent(new Event("online")); window.dispatchEvent(new Event("focus")); });
      assert.equal(await channelCount(), afterUnmount);
      assert.deepEqual(errors, []);
      assert.deepEqual(unexpectedNetwork, []);
      passed++;
      console.log(`PASA: ${passed-beforeViewport} casos S04-A/F01 en Chrome ${viewport.width}x${viewport.height}; ChatWindow y lógica de sincronización reales.`);
      await context.close();
    }
    console.log(`PASA ${passed}/${passed}; transporte sintético, sin tráfico externo ni escrituras remotas.`);
  } finally { await browser.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
