/** Los stubs de una pagina publica que cuenta sus visitas por conexion, cuando esta visita cabe. */
export const visitaQueCabe = {
  "next/headers": { headers: async () => new Headers() },
  "@/lib/rate-limit": { paginaRateLimit: null, getClientIp: () => "203.0.113.7", enforce: async () => ({ ok: true }) },
};
