/**
 * Single source of truth for the OAuth deep-link scheme used by the
 * Capacitor APK. Supabase Auth is configured (in the Dashboard
 * allowlist, confirmed 2026-06-01) to redirect to this exact URL after
 * Google OAuth completes; Android's intent-filter for vicino://auth/*
 * delivers it back to the app.
 *
 * Three consumers share this constant:
 *
 *   1. lib/auth/native-oauth.ts -- passes the value verbatim as the
 *      `redirectTo` option to supabase.auth.signInWithOAuth (equality
 *      semantics: the URL Supabase emits matches exactly).
 *
 *   2. components/capacitor-init.tsx -- uses the value as a PREFIX
 *      against incoming deep-link URLs (esRegresoDeAuth, below). The actual
 *      delivered URL is `vicino://auth/callback?code=...`, so prefix
 *      matching against `vicino://auth/callback` correctly matches.
 *      It opens the links to pages and DEFERS OAuth callback URLs to
 *      consumer 3 (OAuthUrlListener): navigating there would strip the
 *      ?code= query string.
 *
 *   3. components/auth/oauth-url-listener.tsx -- same prefix semantics
 *      (startsWith). It is the one that processes the code via
 *      exchangeCodeForSession. Both 2 and 3 get every link from
 *      lib/navigation/enlaces-nativos.ts.
 *
 * Because every consumer either uses the value verbatim or as a prefix
 * (and the literal value contains no query string), centralizing the
 * three previously-duplicated local constants here is a pure dedup --
 * no semantic change.
 *
 * See `openspec/specs/auth-session/spec.md` line 144 (pre-dedup TODO)
 * and `openspec/specs/auth-mobile/spec.md` for the broader deep-link
 * contract.
 */
export const OAUTH_DEEP_LINK_CALLBACK = "vicino://auth/callback";

/** Un regreso de Auth: el de Google, por el esquema propio, o el de un correo. */
export function esRegresoDeAuth(url: string): boolean {
  return url.startsWith(OAUTH_DEEP_LINK_CALLBACK) || url.startsWith("https://vicinomarket.com/auth/callback");
}

/**
 * Internal deep-link prefix used by the iOS FCM push-token bridge ("Plan C") of
 * the iPhone apps older than 1.2; since 1.2 the token comes from the
 * VicinoAvisos plugin (lib/push/token-iphone.ts) and this prefix is unused. Those
 * apps' AppDelegate fetches the Firebase token and injects it into Capacitor's
 * openURL pipeline as `vicino://fcm-token/<token>`. Two consumers use this as a
 * PREFIX (startsWith), and both stay while someone runs an older app:
 *
 *   1. hooks/usePushNotifications.ts -- its `appUrlOpen` listener detects this
 *      prefix, extracts the verbatim token (split on the prefix) and persists it:
 *      only on iOS, and only as the answer to a registration the app just asked
 *      for.
 *
 *   2. lib/navigation/enlaces-nativos.ts -- hands out every other link and must
 *      SKIP this prefix; otherwise components/capacitor-init.tsx would parse the
 *      URL and navigate to `/<token>` (window.location.href), breaking the app on
 *      every token.
 */
export const FCM_TOKEN_DEEP_LINK_PREFIX = "vicino://fcm-token/";
