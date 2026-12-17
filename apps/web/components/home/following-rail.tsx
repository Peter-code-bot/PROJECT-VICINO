import Link from "@/components/auth/auth-link";
import Image from "next/image";
import { cn } from "@/lib/utils";

export interface FollowedStore {
  id: string;
  name: string;
  letter: string;
  imgUrl?: string;
  hasRecentPosts: boolean;
}

export interface FollowingRailProps {
  stores: FollowedStore[];
}

export function FollowingRail({ stores }: FollowingRailProps) {
  if (!stores || stores.length === 0) return null;

  return (
    <section aria-label="Tiendas seguidas" data-testid="following-rail" className="mb-6 pt-2">
      <h2 className="sr-only">Tiendas seguidas</h2>
      <div className="flex items-center justify-between px-4 mb-3">
        <span
          data-testid="following-counter"
          className="inline-flex items-center justify-center px-2.5 py-0.5 text-xs font-medium rounded-full bg-[var(--bg-elev-2)] text-[var(--fg-muted)] tabular-nums"
          aria-label={`${stores.length} tiendas seguidas`}
        >
          {stores.length}
        </span>
      </div>

      <div className="flex overflow-x-auto gap-4 px-4 pb-2 snap-x scrollbar-none" style={{ scrollbarWidth: "none" }}>
        {stores.map((store) => (
          <Link
            key={store.id}
            href={`/vendedor/${store.id}`}
            data-interaccion="siguiendo_abrir_tienda"
            className="flex flex-col items-center gap-1.5 snap-start shrink-0"
            style={{ width: "60px" }}
            // Prefetch por defecto: /vendedor/[id] ya tiene su loading.tsx.
          >
            <div
              className={cn(
                "relative rounded-[20px] p-[2px]", // +2px extra space for gradient
                store.hasRecentPosts
                  ? "bg-gradient-to-tr from-[var(--brand)] to-[var(--brand-hi)]"
                  : "bg-transparent"
              )}
            >
              <div className="w-[56px] h-[56px] rounded-[18px] bg-[var(--bg)] p-[2px]">
                <div className="w-full h-full rounded-[16px] bg-[var(--bg-elev-2)] overflow-hidden flex items-center justify-center font-bold text-[var(--fg-muted)] text-xl relative">
                  {store.imgUrl ? (
                    // A3 CODEX fix: store avatar 56x56 fijo en el carousel.
                    // Sin sizes, Next genera srcset asumiendo 100vw y serve un
                    // variant gigante para un slot de 56px.
                    <Image
                      src={store.imgUrl}
                      alt={store.name}
                      fill
                      sizes="56px"
                      className="object-cover"
                    />
                  ) : (
                    store.letter
                  )}
                </div>
              </div>
            </div>
            <span className="text-[11px] font-medium text-[var(--fg)] text-center truncate w-full px-0.5">
              {store.name}
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
