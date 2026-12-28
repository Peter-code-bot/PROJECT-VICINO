/** El navegador interno de otra app se reconoce por su user agent: ahí Google no deja entrar. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { navegadorDeOtraApp } from "./navegador-de-otra-app";

const SAFARI_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.1 Mobile/15E148 Safari/604.1";
const CHROME_ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36";
const COMPUTADORA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const INTERNO_ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240905.003; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.58 Mobile Safari/537.36";

/** Muestras reales. Messenger ya se presenta igual que Facebook. */
const MUESTRAS: Array<[quien: string, nombre: string, sistema: "android" | "iphone", userAgent: string]> = [
  ["Instagram en iPhone", "Instagram", "iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_5_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/23F84 Instagram 444.0.0.31.65 (iPhone18,3; iOS 26_5_2; en_US; en; scale=3.00; 1206x2622; IABMV/1; 1047335181) NW/7 Safari/604.1"],
  ["Instagram en iPhone, antes de mandar «Safari/»", "Instagram", "iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 354.0.0.29.90 (iPhone12,8; iOS 18_1; en_US; en; scale=2.00; 750x1334; 654111336; IABMV/1)"],
  ["Instagram en Android", "Instagram", "android", `${INTERNO_ANDROID} Instagram 355.1.0.44.103 Android (34/14; 420dpi; 1080x2205; Google/google; Pixel 8; shiba; shiba; en_US; 658190016)`],
  ["Facebook en iPhone", "Facebook", "iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/23G83 Safari/604.1 [FBAN/FBIOS;FBAV/577.1.0.69.74;FBBV/1058113930;FBDV/iPhone18,2;FBMD/iPhone;FBSN/iOS;FBSV/26.6.1;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5;FBRV/1062855898;IABMV/1]"],
  ["Facebook en iPhone, con MetaIAB", "Facebook", "iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22G100 Safari/604.1 MetaIAB Facebook"],
  ["Facebook en Android", "Facebook", "android", "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240905.003; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.83 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/488.0.0.62.79;IABMV/1;]"],
  ["Messenger en iPhone", "Facebook", "iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/482.2.0.68.110;FBBV/658316928;FBDV/iPhone12,8;FBMD/iPhone;FBSN/iOS;FBSV/18.1;FBSS/2;FBCR/;FBID/phone;FBLC/en_US;FBOP/80]"],
  ["Messenger en Android", "Facebook", "android", `${INTERNO_ANDROID} [FB_IAB/FB4A;FBAV/482.0.0.71.108;]`],
  ["TikTok en iPhone", "TikTok", "iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 BytedanceWebview/d8a21c6 musical_ly_33.2.1 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/en Region/US FalconTag/BDB55B46-0286-4504-847E-C8300CB9F79D"],
  ["TikTok en iPhone, con «Safari/»", "TikTok", "iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1 musical_ly_41.9.0"],
  ["TikTok en Android", "TikTok", "android", "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UQ1A.240105.004; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/121.0.6167.143 Mobile Safari/537.36 musical_ly_2023303040 JsSdk/1.0 NetType/WIFI Channel/googleplay AppName/musical_ly app_version/33.3.4 ByteLocale/en ByteFullLocale/en Region/US AppId/1233 Spark/1.5.0.5-alpha.2 AppVersion/33.3.4 BytedanceWebview/d8a21c6"],
  ["Threads en Android", "Threads", "android", `${INTERNO_ANDROID} Barcelona 355.0.0.39.109 Android (34/14; 420dpi; 1080x2205; Google/google; Pixel 8; shiba; shiba; en_US; 657318936)`],
  ["X en iPhone", "X", "iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 10_2_1 like Mac OS X) AppleWebKit/602.3.12 (KHTML, like Gecko) Mobile/14D27 Twitter for iPhone"],
  ["Snapchat en iPhone", "Snapchat", "iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3.1 Mobile/15E148 Snapchat/12.72.0.39 (like Safari/8617.2.4.10.8, panda)"],
  ["Pinterest en iPhone", "Pinterest", "iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Pinterest/iOS"],
];

for (const [quien, nombre, sistema, userAgent] of MUESTRAS) {
  test(`${quien}: se reconoce`, () => assert.deepEqual(navegadorDeOtraApp(userAgent), { nombre, sistema }));
}

/** Lo que cada app agrega. Aquí va sobre un navegador normal: hay versiones que ya no mandan ninguna otra seña. */
const MARCAS: Array<[marca: string, nombre: string]> = [
  ["Instagram 444.0.0.31.65", "Instagram"],
  ["[FBAN/FBIOS;FBAV/577.1.0.69.74]", "Facebook"],
  ["[FB_IAB/FB4A;FBAV/488.0.0.62.79;IABMV/1;]", "Facebook"],
  ["[FBAN/EMA;FBAV/488.0.0.62.79]", "Facebook"],
  ["MetaIAB Facebook", "Facebook"],
  ["[FBAN/MessengerForiOS;FBAV/482.2.0.68.110]", "Messenger"],
  ["[FB_IAB/MESSENGER;FBAV/482.0.0.71.108;]", "Messenger"],
  ["musical_ly_41.9.0", "TikTok"],
  ["trill_41.9.0", "TikTok"],
  ["AppName/ultralite", "TikTok"],
  ["Barcelona 355.0.0.39.109", "Threads"],
  ["Twitter", "X"],
  ["[LinkedInApp]", "LinkedIn"],
  ["Snapchat/12.72.0.39", "Snapchat"],
  ["Pinterest/iOS", "Pinterest"],
];

for (const [marca, nombre] of MARCAS) {
  test(`«${marca}» es ${nombre} en los dos teléfonos, y en una computadora no cuenta`, () => {
    assert.deepEqual(navegadorDeOtraApp(`${CHROME_ANDROID} ${marca}`), { nombre, sistema: "android" });
    assert.deepEqual(navegadorDeOtraApp(`${SAFARI_IPHONE} ${marca}`), { nombre, sistema: "iphone" });
    assert.equal(navegadorDeOtraApp(`${COMPUTADORA} ${marca}`), null);
  });
}

test("en Android cuenta también el que no dice de qué app es", () => {
  assert.deepEqual(navegadorDeOtraApp(INTERNO_ANDROID), { nombre: null, sistema: "android" });
});

const NORMALES: Record<string, string> = {
  "Safari en iPhone": SAFARI_IPHONE,
  "una página guardada en el inicio de iPhone": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  "una página guardada en el inicio de iPhone, sin «Safari/»": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  "Chrome en iPhone": "Mozilla/5.0 (iPhone; CPU iPhone OS 26_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/153.0.8010.24 Mobile/15E148 Safari/604.1",
  "Chrome en Android": CHROME_ANDROID,
  "Samsung Internet": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/30.0 Chrome/143.0.0.0 Mobile Safari/537.36",
  "Firefox en Android": "Mozilla/5.0 (Android 16; Mobile; rv:155.0) Gecko/155.0 Firefox/155.0",
  "Edge en Android": `${CHROME_ANDROID} EdgA/152.0.0.0`,
  "la app de Google en iPhone": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/334.0.674067880 Mobile/15E148 Safari/604.1",
  "la app de Google en Android": `${INTERNO_ANDROID} GSA/15.38.32.28.arm64`,
  "Chrome en computadora": COMPUTADORA,
  "Edge en computadora": `${COMPUTADORA} Edg/131.0.0.0`,
  "Safari en Mac, que es como se presenta un iPad": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  "un navegador que no dice nada": "",
};

for (const [quien, userAgent] of Object.entries(NORMALES)) {
  test(`${quien}: no es otra app`, () => assert.equal(navegadorDeOtraApp(userAgent), null));
}
