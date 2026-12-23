import { randomInt } from "node:crypto";
import { onboardingUsernameSchema } from "@vicino/shared";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { enforce, profileUsernameLookupRateLimit } from "@/lib/rate-limit";
import {
  usernameLookupSchema,
  usernameSuggestionBase,
  usernameSuggestionCandidates,
} from "@/lib/onboarding/username-suggestions";

const NO_CACHE = { "Cache-Control": "private, no-store" };

async function checkUsername(request: Request, withSuggestions: boolean) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "Necesitas iniciar sesión." }, { status: 401, headers: NO_CACHE });

  const rate = await enforce(profileUsernameLookupRateLimit, `onboarding-username:${user.id}`);
  if (!rate.ok) return Response.json({ error: rate.error }, { status: 429, headers: NO_CACHE });

  let username: string;
  if (withSuggestions) {
    username = new URL(request.url).searchParams.get("username") ?? "";
  } else {
    if (request.headers.get("content-type")?.split(";", 1)[0] !== "application/json") {
      return Response.json({ error: "Consulta de ID inválida." }, { status: 415, headers: NO_CACHE });
    }
    const body: { username?: unknown } | null = await request.json().catch(() => null);
    if (typeof body?.username !== "string") {
      return Response.json({ error: "Consulta de ID inválida." }, { status: 400, headers: NO_CACHE });
    }
    username = body.username;
  }
  // No mandar entradas ilimitadas a la base ni capturarlas en diagnósticos.
  if (username.length > 100) {
    return Response.json({ username: "", status: "invalid", message: "Máximo 30 caracteres.", suggestions: [] }, { headers: NO_CACHE });
  }
  const format = onboardingUsernameSchema.safeParse(username);
  if (username && !format.success) {
    return Response.json({ username, status: "invalid", message: format.error.issues[0]!.message, suggestions: [] }, { headers: NO_CACHE });
  }

  let base: string | null = null;
  if (withSuggestions) {
    const { data: profile, error: profileError } = await supabase.from("profiles")
      .select("nombre").eq("id", user.id).single();
    if (profileError || !profile) {
      Sentry.captureException(profileError ?? new Error("Perfil ausente al sugerir usuario"), { tags: { action: "onboarding_username" } });
      return Response.json({ error: "No pudimos cargar tus opciones. Intenta de nuevo." }, { status: 503, headers: NO_CACHE });
    }
    base = usernameSuggestionBase(user.email, profile.nombre);
  }

  const seed = withSuggestions ? randomInt(9000) : 0;
  for (let attempt = 0; attempt < (withSuggestions ? 2 : 1); attempt++) {
    const { data, error } = await supabase.rpc("consultar_usuarios_onboarding", {
      p_username: username,
      p_sugerencias: base === null ? [] : usernameSuggestionCandidates(base, seed + attempt * 24),
    });
    if (error?.code === "PT429") {
      return Response.json({ error: "Espera un momento antes de volver a consultar." }, { status: 429, headers: NO_CACHE });
    }
    if (error) {
      Sentry.captureException(new Error("Falló la consulta de disponibilidad de ID"), {
        tags: { action: "onboarding_username", databaseCode: error.code },
      });
      break;
    }
    const parsed = usernameLookupSchema.safeParse(data);
    if (!parsed.success) {
      Sentry.captureException(new Error("Respuesta de opciones de usuario inválida"), { tags: { action: "onboarding_username" } });
      break;
    }
    if (!withSuggestions || parsed.data.suggestions.length === 3) {
      return Response.json(parsed.data, { headers: NO_CACHE });
    }
  }
  return Response.json({ error: "No pudimos comprobar la disponibilidad. Intenta de nuevo." }, { status: 503, headers: NO_CACHE });
}

export async function GET(request: Request) {
  return checkUsername(request, true);
}

export async function POST(request: Request) {
  return checkUsername(request, false);
}
