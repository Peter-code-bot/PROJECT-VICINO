import { paginaDelVigente, type PropsDePaginaLegal } from "@/components/legal/pagina-legal";

export const metadata = { title: "Aviso de Privacidad Integral" };

export default function PrivacidadPage(props: PropsDePaginaLegal) {
  return paginaDelVigente("aviso", props);
}
