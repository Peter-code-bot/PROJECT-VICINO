/**
 * El FormData como lo lee una Server Action y no como lo arma el formulario: al
 * viajar en multipart, cada salto de linea de un texto pasa a ser \r\n. Un
 * FormData pasado a mano a la accion esconde ese cambio.
 */
export function formularioRecibido(enviado: FormData): Promise<FormData> {
  return new Response(enviado).formData();
}
