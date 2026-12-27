import { paginaDelProximo, type PropsDePaginaLegal } from "@/components/legal/pagina-legal";

export const metadata = { title: "Próximo Aviso de Privacidad", robots: { index: false } };

export default function PrivacidadProximaPage(props: PropsDePaginaLegal) {
  return paginaDelProximo("aviso", props);
}
