import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchConLimite } from "./fetch-con-limite";
import type { Database } from "@/types/database.types";

export function createClient() {
// El generic Database es lo que hace que tsc valide los nombres de columna
// de cada .select(). Sin el, un select de una columna que no existe compila
// y PostgREST devuelve { data: null, error }, que es como se perdieron cuatro
// selects en silencio. Los tipos se regeneran con: node scripts/gen-types.mjs
  const cliente: SupabaseClient<Database> = createBrowserClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { fetch: fetchConLimite(fetch, process.env.NEXT_PUBLIC_SUPABASE_URL!) },
      // El pase de los canales en vivo. Si la sesión no se pudo renovar, supabase-js lo cambia por la llave pública y
      // un canal abierto se queda mudo; lanzando, sigue con el que tenía.
      realtime: {
        accessToken: async () => {
          const { data, error } = await cliente.auth.getSession();
          if (error) throw error;
          return data.session?.access_token ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
        },
      },
    },
  );
  return cliente;
}
