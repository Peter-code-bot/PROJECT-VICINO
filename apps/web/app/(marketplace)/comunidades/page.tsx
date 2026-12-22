import { redirect } from "next/navigation";

// Las comunidades se listan en el inicio, en su propia pestaña.
export default function ComunidadesIndice() {
  redirect("/?feed=comunidades");
}
