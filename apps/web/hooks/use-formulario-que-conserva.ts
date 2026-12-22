"use client";

import { useState, useTransition, type SubmitEvent } from "react";

interface FormularioQueConserva<E> {
  estado: E;
  pendiente: boolean;
  /** Van en el <form>: <form {...formulario}>. */
  formulario: { method: "post"; onSubmit: (evento: SubmitEvent<HTMLFormElement>) => void };
}

/**
 * Envía un formulario sin perder lo escrito cuando la acción dice que no.
 *
 * Con <form action={…}> React vacía los campos al terminar la acción, aunque
 * haya contestado con un error: un solo dato mal obligaba a escribir todo otra
 * vez. Y un <select> controlado saltaba a su primera opción sin que su estado se
 * enterara, así que el segundo envío mandaba otra cosa. Aquí se envía a mano y
 * los campos se vacían solo si salió bien.
 *
 * El `method` es por si se envía antes de que cargue el JavaScript: sin él, el
 * navegador pondría los campos (la clave incluida) en la dirección.
 */
export function useFormularioQueConserva<E extends { ok?: boolean }>(
  accion: (previo: E, datos: FormData) => Promise<E>,
  inicial: E,
): FormularioQueConserva<E> {
  const [estado, setEstado] = useState(inicial);
  const [pendiente, startTransition] = useTransition();

  function onSubmit(evento: SubmitEvent<HTMLFormElement>) {
    evento.preventDefault();
    const formulario = evento.currentTarget;
    const datos = new FormData(formulario);
    startTransition(async () => {
      const siguiente = await accion(estado, datos);
      setEstado(siguiente);
      if (siguiente.ok) formulario.reset();
    });
  }

  return { estado, pendiente, formulario: { method: "post", onSubmit } };
}
