"use client";

import { useState } from "react";

import { abrirATodas } from "./actions";
import { ConfirmarConClave } from "./confirmar-con-clave";

const ABRIR = {
  boton: "Abrir a todas las tiendas",
  titulo: "¿Abrir «Mis redes» a todas las tiendas?",
  cuerpo:
    "Cualquier cuenta con modo vendedor que no esté suspendida podrá conectar sus redes, esté o no en la lista. " +
    "Ábrelo solo cuando Meta haya aprobado los permisos de la app.",
  confirmar: "Abrir a todas",
};

const CERRAR = {
  boton: "Dejar solo las de la lista",
  titulo: "¿Dejar solo las de la lista?",
  cuerpo:
    "Las tiendas que no están en la lista ya no podrán conectar ni volver a conectar sus redes. " +
    "Las redes que ya conectaron siguen igual, y las pueden soltar cuando quieran.",
  confirmar: "Dejar solo la lista",
};

/** Abre «Mis redes» a todas las tiendas, o la regresa a las de la lista. */
export function AbrirATodas({ abierto }: { abierto: boolean }): React.JSX.Element {
  // Lo que se preguntó al abrir el diálogo, y es lo que se manda: el panel puede refrescarse con otra cosa mientras se escribe la clave.
  const [abrir, setAbrir] = useState(!abierto);
  return (
    <ConfirmarConClave
      {...(abrir ? ABRIR : CERRAR)}
      boton={(abierto ? CERRAR : ABRIR).boton}
      alAbrir={() => setAbrir(!abierto)}
      hacer={(clave) => abrirATodas(abrir, clave)}
    />
  );
}
