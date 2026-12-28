import { paginaDelVigente, type PropsDePaginaLegal } from "@/components/legal/pagina-legal";

export const metadata = { title: "Términos y Condiciones" };

export default function TerminosPage(props: PropsDePaginaLegal) {
  return paginaDelVigente("terminos", props);
}
