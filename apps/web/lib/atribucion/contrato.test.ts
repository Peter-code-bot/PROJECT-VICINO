import assert from "node:assert/strict";
import { test } from "node:test";
import { campaignCode, campaignClaimTerminal, CAMPAIGN_TTL_SECONDS, inquiryContext, preparedCampaign } from "./contrato";
import { chatEntryRequest, chatEntryDestination } from "./chat-entry";
import { attributionCaptureEnabled } from "./flags";
import { enqueueCampaign } from "./cola";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

test("campaign contract accepts only a bounded opaque code, never free text/URLs/OAuth tokens", () => {
  assert.equal(campaignCode("abcDEF_12345-xyz"), "abcDEF_12345-xyz");
  for (const value of [undefined, null, {}, "short", "a".repeat(65), " https://example.test", "test@example.test", "eyJhbGci.a.signature", "a".repeat(12) + "\n"]) assert.equal(campaignCode(value), null);
  assert.equal(CAMPAIGN_TTL_SECONDS, 604800);
});

test("only a server nonce with a valid expiry is accepted", () => {
  assert.equal(preparedCampaign({ token: A, vence_en: "2026-12-09T12:00:00Z" })?.token, A);
  for (const value of [null, { token: A, vence_en: "invalid" }, { token: "campaign_name", vence_en: "2026-12-09" }]) assert.equal(preparedCampaign(value), null);
});

test("unverified email/profile or disabled SQL retains the nonce for bounded later retry", () => {
  for (const estado of ["pendiente", "desactivado", "unknown_future_state"]) assert.equal(campaignClaimTerminal({ estado }), false);
  for (const estado of ["registrado", "repetido", "desconocido"]) assert.equal(campaignClaimTerminal({ estado }), true);
  assert.equal(campaignClaimTerminal(null), false);
});

test("only a ready query yields a message context", () => {
  assert.equal(inquiryContext({ estado: "desactivado", contexto_id: A }), null);
  assert.equal(inquiryContext({ estado: "listo", contexto_id: A }), A);
});

test("contact opening carries only explicit listing; missing/invalid buy key cannot send intent", () => {
  assert.equal(chatEntryRequest(B, A, "buy").intencion, "contacto");
  assert.equal(chatEntryRequest(B, A, "buy", "invalid").clave, undefined);
  const invalidVariant = "22222222-2222-4222-1222-222222222222";
  assert.deepEqual(chatEntryRequest(B, A, "buy", invalidVariant), { sellerId: B, productId: A, intencion: "contacto", clave: undefined });
  assert.equal(chatEntryDestination(B, A, "buy", invalidVariant), `/chat/${B}?consultaProducto=${A}&sinIntencion=1`);
  assert.equal(chatEntryRequest(B, A, "buy", B).intencion, "compra");
  assert.equal(chatEntryDestination(B, A), `/chat/${B}?consultaProducto=${A}`);
  assert.equal(chatEntryDestination(B, A, "buy", B), `/chat/${B}`);
  assert.equal(chatEntryDestination(B), `/chat/${B}`);
  assert.match(chatEntryDestination(B, A, "buy"), /sinIntencion=1/);
});

test("attribution rollout is off by default and requires exact true", () => {
  const before = process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_ATTRIBUTION_ENABLED;
  try {
    delete process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_ATTRIBUTION_ENABLED;
    assert.equal(attributionCaptureEnabled(), false);
    process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = "1";
    assert.equal(attributionCaptureEnabled(), false);
    process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = "true";
    assert.equal(attributionCaptureEnabled(), true);
  } finally {
    if (before === undefined) delete process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_ATTRIBUTION_ENABLED;
    else process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = before;
  }
});

test("pending campaign requests remain ordered across remounts; an outage does not poison the queue", async () => {
  const seen: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const first = enqueueCampaign(async () => { seen.push("first"); await gate; });
  const second = enqueueCampaign(async () => { seen.push("second"); });
  await Promise.resolve();
  assert.deepEqual(seen, ["first"]);
  release(); await Promise.all([first, second]);
  assert.deepEqual(seen, ["first", "second"]);
  await assert.rejects(enqueueCampaign(async () => { throw new Error("synthetic outage"); }));
  await enqueueCampaign(async () => { seen.push("recovered"); });
  assert.equal(seen.at(-1), "recovered");
});
