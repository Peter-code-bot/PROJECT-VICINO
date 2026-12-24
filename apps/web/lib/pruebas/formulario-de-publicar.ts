/**
 * El formulario de publicar abierto sin navegador, con sus modulos de verdad.
 * No corre efectos ni manda nada: para leer lo que ofrece y lo que mandaria.
 */
import { buscarElementos, cargarReal } from "./cargar-real";
import { pintorDeCliente, textoDe } from "./pintar-cliente";

export async function abrirFormulario(initialValues?: object, mode = "create") {
  const pintor = pintorDeCliente();
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: { ...pintor.react, useId: () => "id", useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer() },
      "next/dynamic": { default: () => () => null },
      "./actions": {},
    },
    aislarEntrada: {
      reales: ["./por-que-se-cobra", "./renta-o-inmueble", "./use-respaldo", "@/lib/publicaciones/respaldo-de-publicar", "@vicino/shared", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils"],
    },
  });
  const pantalla = pintor.montar(ProductForm, { userId: "v1", mode, decimalesAproximada: 2, initialValues });
  const lista = (id: string) => buscarElementos(pantalla.arbol(), "select").find(({ props }) => props?.id === id);
  const campo = (nombre: string) => ["input", "select", "textarea"].flatMap((tipo) => buscarElementos(pantalla.arbol(), tipo))
    .find(({ props }) => props?.name === nombre && (props.type !== "radio" || props.checked))?.props;
  const opciones = () => buscarElementos(pantalla.arbol(), "label").flatMap((etiqueta) => {
    const radio = buscarElementos(etiqueta, "input").find(({ props }) => props?.name === "tipo")?.props;
    return radio ? [{ nombre: textoDe(etiqueta), marcada: radio.checked === true, elegir: radio.onChange as () => void }] : [];
  });
  return {
    ...pantalla, campo, lista, opciones,
    texto: () => textoDe(pantalla.arbol()),
    marcadas: () => opciones().filter(({ marcada }) => marcada).map(({ nombre }) => nombre),
    elegir: (nombre: string) => opciones().find((opcion) => opcion.nombre.startsWith(nombre))!.elegir(),
    entrega: () => campo("tipo_entrega")?.value ?? campo("tipo_entrega")?.defaultValue,
    elegidas: () => JSON.parse(String(campo("categories")?.value)) as { slug: string; is_primary: boolean }[],
    async agregar(categoria: string) {
      await pantalla.tocar(pantalla.botones().find((nombre) => /(una|otra) categoría$/.test(nombre))!);
      await pantalla.tocar(pantalla.botones().find((nombre) => nombre.startsWith(categoria))!);
    },
    cambiar: (id: string, value: string) => (lista(id)?.props?.onChange as (evento: object) => void)({ target: { value } }),
  };
}
