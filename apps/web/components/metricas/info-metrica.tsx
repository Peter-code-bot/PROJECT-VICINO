"use client";

import * as Popover from "@radix-ui/react-popover";
import { useEffect, useRef, useState, type ReactNode } from "react";

export function InfoMetrica({ titulo, children }: { titulo: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pressed = useRef(false);

  const cancel = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={`Información sobre ${titulo}`}
        className="grid size-11 shrink-0 touch-manipulation select-none place-items-center rounded-xl text-muted-foreground hover:text-fg [-webkit-touch-callout:none]"
        onPointerDown={(event) => {
          cancel();
          pressed.current = false;
          if (event.pointerType === "touch" && !open) {
            timer.current = setTimeout(() => {
              pressed.current = true;
              setOpen(true);
            }, 500);
          }
        }}
        onPointerUp={cancel}
        onPointerCancel={cancel}
        onPointerLeave={cancel}
        onContextMenu={(event) => event.preventDefault()}
        onClick={(event) => {
          if (pressed.current && event.detail > 0) event.preventDefault();
          pressed.current = false;
        }}
      >
        <span aria-hidden="true" className="grid size-5 place-items-center rounded-full border border-border bg-card text-xs font-semibold leading-none">i</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={titulo}
          align="end"
          sideOffset={4}
          collisionPadding={12}
          className="z-[60] w-64 max-w-[calc(100vw-24px)] rounded-xl border border-border bg-popover p-3 text-sm text-popover-foreground shadow-lg"
        >
          <p className="font-semibold">{titulo}</p>
          <p className="mt-1">{children}</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
