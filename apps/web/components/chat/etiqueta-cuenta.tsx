/**
 * La etiqueta de la cuenta que recibio un chat, en la bandeja unificada: su
 * mini avatar de 20 px con borde, encimado abajo a la derecha del avatar del
 * otro (design.md, «La interfaz a 375 px»).
 *
 * Es adorno para el lector de pantalla: la fila ya dice «Para <cuenta> · ».
 * El borde toma el fondo de la fila, asi que se ve como un recorte en los dos
 * temas.
 */
import { UserAvatar } from "@/components/ui/user-avatar";

interface EtiquetaCuentaProps {
  nombre: string;
  foto: string | null;
}

export function EtiquetaCuenta({ nombre, foto }: EtiquetaCuentaProps) {
  return (
    <span aria-hidden="true" className="absolute -bottom-0.5 -right-0.5">
      <UserAvatar
        src={foto}
        name={nombre}
        size="xs"
        className="h-5 w-5 text-[9px] shadow-[0_0_0_2px_var(--sidebar-bg)]"
      />
    </span>
  );
}
