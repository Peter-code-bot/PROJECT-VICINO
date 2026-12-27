import { paginaDelProximo, type PropsDePaginaLegal } from "@/components/legal/pagina-legal";

export const metadata = { title: "Próximos Términos y Condiciones", robots: { index: false } };

export default function TerminosProximosPage(props: PropsDePaginaLegal) {
  return paginaDelProximo("terminos", props);
}
