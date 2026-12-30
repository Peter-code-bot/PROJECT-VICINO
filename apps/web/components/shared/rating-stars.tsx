import { Star } from "lucide-react";
import { cn } from "@/lib/utils";

interface RatingStarsProps {
  rating: number;
  count?: number;
  size?: "sm" | "md" | "lg";
  className?: string;
  emptyStarClassName?: string;
}

const STAR_SIZE_MAP = {
  sm: "h-3 w-3",
  md: "h-4 w-4",
  lg: "h-5 w-5",
} as const;

export function RatingStars({
  rating,
  count,
  size = "sm",
  className,
  emptyStarClassName,
}: RatingStarsProps) {
  const starSize = STAR_SIZE_MAP[size];

  return (
    <div className={cn("flex items-center gap-1 shrink-0 min-w-0", className)}>
      <div className="flex gap-0.5 shrink-0">
        {[1, 2, 3, 4, 5].map((star) => (
          <Star
            key={star}
            className={cn(
              starSize,
              "transition-colors duration-200",
              star <= Math.round(rating)
                ? "fill-gold text-gold"
                // Tenue: con `--border`, casi negro de día y casi blanco de noche, las vacías parecían llenas.
                : (emptyStarClassName ?? "fill-[color:var(--fg)] text-[color:var(--fg)] opacity-20")
            )}
          />
        ))}
      </div>
      {rating > 0 && (
        <span className="text-xs text-muted-foreground font-medium whitespace-nowrap tabular-nums">
          {rating.toFixed(1)}
          {count !== undefined && ` (${count})`}
        </span>
      )}
    </div>
  );
}
