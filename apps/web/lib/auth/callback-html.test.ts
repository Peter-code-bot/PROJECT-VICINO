import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  construirUrlsAppCallback,
  escaparAtributoHtml,
  serializarJsonParaScript,
} from "./callback-html";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROUTE_PATH = join(__dirname, "../../app/auth/callback-server/route.ts");

test("escaparAtributoHtml escapa comillas y delimitadores HTML para evitar ruptura de atributo", () => {
  const payload = 'https://vicinomarket.com/auth/callback-server?next="><script>alert(1)</script>&x=\'y\'';
  const escaped = escaparAtributoHtml(payload);
  assert.equal(escaped.includes('"'), false);
  assert.equal(escaped.includes("'"), false);
  assert.equal(escaped.includes("<"), false);
  assert.equal(escaped.includes(">"), false);
  assert.match(escaped, /&quot;/);
  assert.match(escaped, /&lt;script&gt;/);
  assert.match(escaped, /&amp;x=&#39;y&#39;/);
});

test("serializarJsonParaScript neutraliza </script>, <>& y separadores de linea JS", () => {
  const malicioso = 'intent://host/auth?a=</script><script>alert(1)</script>&b=1\u2028\u2029';
  const serialized = serializarJsonParaScript(malicioso);
  assert.equal(serialized.includes("</script>"), false);
  assert.equal(serialized.includes("<"), false);
  assert.equal(serialized.includes(">"), false);
  assert.equal(serialized.includes("&"), false);
  assert.equal(serialized.includes("\u2028"), false);
  assert.equal(serialized.includes("\u2029"), false);
  assert.match(serialized, /\\u003c\/script\\u003e/);
  assert.equal(JSON.parse(serialized), malicioso);
});

test("construirUrlsAppCallback preserva query normalizada y esquema", () => {
  const { reintentoUrl, intentUrl } = construirUrlsAppCallback(
    'https://vicinomarket.com/auth/callback-server?code=abc&next="/explorar"',
  );
  assert.equal(
    reintentoUrl,
    "https://vicinomarket.com/auth/callback-server?code=abc&next=%22/explorar%22",
  );
  assert.equal(
    intentUrl,
    "intent://vicinomarket.com/auth/callback-server?code=abc&next=%22/explorar%22#Intent;scheme=https;package=com.vicino.mx;end",
  );
});

test("callback-server no filtra error.message en details ni interpola request.url crudo", () => {
  const src = readFileSync(ROUTE_PATH, "utf8");
  assert.equal(src.includes("details="), false);
  assert.equal(src.includes("errorMessage"), false);
  assert.match(src, /escaparAtributoHtml\(intentUrl\)/);
  assert.match(src, /escaparAtributoHtml\(reintentoUrl\)/);
  assert.match(src, /serializarJsonParaScript\(intentUrl\)/);
});
