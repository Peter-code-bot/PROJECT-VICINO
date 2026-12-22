"use client";

import Link from "next/link";
import type { JSX } from "react";
import { clasesDeBoton } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * «Volver a Chats», en los avisos del chat de otra cuenta
 * (app/(marketplace)/chat/[id]/chat-de-otra-cuenta.tsx). En la conversacion no
 * hay cabecera ni barra en el movil: sin esto no habria por donde volver.
 *
 * Se ve como el Button secondary lg, hover incluido, mas el anillo de foco que
 * ya tenia.
 */
export function VolverAChats(): JSX.Element {
  return (
    <Link
      href="/chat"
      className={cn(
        clasesDeBoton("secondary", "lg"),
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
      )}
    >
      Volver a Chats
    </Link>
  );
}
