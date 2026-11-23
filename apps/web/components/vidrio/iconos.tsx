/**
 * Iconos del vidrio (Liquid Glass web, spec de Javier del 22-nov-2026).
 *
 * Barra inferior: los MISMOS Phosphor (MIT) que usa la app iOS V6, copiados
 * de ios/App/App/Assets.xcassets/tab-nav-*.svg: contorno en reposo y relleno
 * en la pestaña activa. Si cambian alla, se cambian aqui.
 *
 * Header: la app iOS dibuja SF Symbols (sparkles, trophy, bell,
 * line.3.horizontal). La licencia de SF Symbols solo permite usarlos en
 * plataformas de Apple, asi que aqui van dibujos propios con la misma idea:
 * destellos rellenos, trofeo con asas, campana y tres barras gruesas, en trazo
 * de 2.2 y no el fino de lucide.
 */
import type { SVGProps } from "react";

type Icono = (props: SVGProps<SVGSVGElement>) => React.JSX.Element;

function phosphor(d: string): Icono {
  function IconoPhosphor(props: SVGProps<SVGSVGElement>) {
    return (
      <svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" focusable="false" {...props}>
        <path d={d} />
      </svg>
    );
  }
  return IconoPhosphor;
}

export const IconoInicio = phosphor("M219.31,108.68l-80-80a16,16,0,0,0-22.62,0l-80,80A15.87,15.87,0,0,0,32,120v96a8,8,0,0,0,8,8h64a8,8,0,0,0,8-8V160h32v56a8,8,0,0,0,8,8h64a8,8,0,0,0,8-8V120A15.87,15.87,0,0,0,219.31,108.68ZM208,208H160V152a8,8,0,0,0-8-8H104a8,8,0,0,0-8,8v56H48V120l80-80,80,80Z");
export const IconoInicioActiva = phosphor("M224,120v96a8,8,0,0,1-8,8H160a8,8,0,0,1-8-8V164a4,4,0,0,0-4-4H108a4,4,0,0,0-4,4v52a8,8,0,0,1-8,8H40a8,8,0,0,1-8-8V120a16,16,0,0,1,4.69-11.31l80-80a16,16,0,0,1,22.62,0l80,80A16,16,0,0,1,224,120Z");
export const IconoBuscar = phosphor("M229.66,218.34l-50.07-50.06a88.11,88.11,0,1,0-11.31,11.31l50.06,50.07a8,8,0,0,0,11.32-11.32ZM40,112a72,72,0,1,1,72,72A72.08,72.08,0,0,1,40,112Z");
export const IconoBuscarActiva = phosphor("M168,112a56,56,0,1,1-56-56A56,56,0,0,1,168,112Zm61.66,117.66a8,8,0,0,1-11.32,0l-50.06-50.07a88,88,0,1,1,11.32-11.31l50.06,50.06A8,8,0,0,1,229.66,229.66ZM112,184a72,72,0,1,0-72-72A72.08,72.08,0,0,0,112,184Z");
export const IconoVender = phosphor("M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm48-88a8,8,0,0,1-8,8H136v32a8,8,0,0,1-16,0V136H88a8,8,0,0,1,0-16h32V88a8,8,0,0,1,16,0v32h32A8,8,0,0,1,176,128Z");
export const IconoVenderActiva = phosphor("M128,24A104,104,0,1,0,232,128,104.13,104.13,0,0,0,128,24Zm40,112H136v32a8,8,0,0,1-16,0V136H88a8,8,0,0,1,0-16h32V88a8,8,0,0,1,16,0v32h32a8,8,0,0,1,0,16Z");
export const IconoChat = phosphor("M128,24A104,104,0,0,0,36.18,176.88L24.83,210.93a16,16,0,0,0,20.24,20.24l34.05-11.35A104,104,0,1,0,128,24Zm0,192a87.87,87.87,0,0,1-44.06-11.81,8,8,0,0,0-6.54-.67L40,216,52.47,178.6a8,8,0,0,0-.66-6.54A88,88,0,1,1,128,216Z");
export const IconoChatActiva = phosphor("M232,128A104,104,0,0,1,79.12,219.82L45.07,231.17a16,16,0,0,1-20.24-20.24l11.35-34.05A104,104,0,1,1,232,128Z");
export const IconoPerfil = phosphor("M230.92,212c-15.23-26.33-38.7-45.21-66.09-54.16a72,72,0,1,0-73.66,0C63.78,166.78,40.31,185.66,25.08,212a8,8,0,1,0,13.85,8c18.84-32.56,52.14-52,89.07-52s70.23,19.44,89.07,52a8,8,0,1,0,13.85-8ZM72,96a56,56,0,1,1,56,56A56.06,56.06,0,0,1,72,96Z");
export const IconoPerfilActiva = phosphor("M230.93,220a8,8,0,0,1-6.93,4H32a8,8,0,0,1-6.92-12c15.23-26.33,38.7-45.21,66.09-54.16a72,72,0,1,1,73.66,0c27.39,8.95,50.86,27.83,66.09,54.16A8,8,0,0,1,230.93,220Z");

/** Destellos rellenos: uno grande y dos pequeños, cada uno de cuatro puntas. */
export function IconoDestellos(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" {...props}>
      <path d="M10 4.5Q10.9 11.1 17.5 12Q10.9 12.9 10 19.5Q9.1 12.9 2.5 12Q9.1 11.1 10 4.5Z" />
      <path d="M18.5 1.8Q18.9 4.6 21.7 5Q18.9 5.4 18.5 8.2Q18.1 5.4 15.3 5Q18.1 4.6 18.5 1.8Z" />
      <path d="M18.5 15.6Q18.8 17.7 20.9 18Q18.8 18.3 18.5 20.4Q18.2 18.3 16.1 18Q18.2 17.7 18.5 15.6Z" />
    </svg>
  );
}

/** Trofeo con asas a los lados, copa rellena. */
export function IconoTrofeo(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props}>
      <path d="M7 3.5h10v5.2a5 5 0 0 1-10 0z" fill="currentColor" />
      <path d="M7 5.5H4.6a.6.6 0 0 0-.6.6v.9a3.6 3.6 0 0 0 3.4 3.6" />
      <path d="M17 5.5h2.4a.6.6 0 0 1 .6.6v.9a3.6 3.6 0 0 1-3.4 3.6" />
      <path d="M12 13.8v3.4" />
      <path d="M8 20.5h8" />
      <path d="M9.5 17.2h5v3.3h-5z" fill="currentColor" />
    </svg>
  );
}

/** Campana de contorno grueso. */
export function IconoCampana(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props}>
      <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.6 1.8a.5.5 0 0 1-.4.9H4.8a.5.5 0 0 1-.4-.9z" />
      <path d="M10 21.2a2.2 2.2 0 0 0 4 0" />
    </svg>
  );
}

/** line.3.horizontal: tres barras gruesas y anchas. */
export function IconoMenu(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" {...props}>
      <rect x="3.5" y="5.4" width="17" height="2.3" rx="1.15" />
      <rect x="3.5" y="10.85" width="17" height="2.3" rx="1.15" />
      <rect x="3.5" y="16.3" width="17" height="2.3" rx="1.15" />
    </svg>
  );
}
