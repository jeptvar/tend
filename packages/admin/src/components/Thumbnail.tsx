import type { MediaItem } from "../lib/media.ts";
import { Icon } from "./icons.tsx";

/**
 * A picture with see-through parts has no colour of its own behind it (the server gives it
 * none), and is nearly always a logo or a drawing, which cut to fit would lose its edges.
 */
export function isSeeThrough(item: MediaItem): boolean {
  return item.kind === "image" && item.dominantColor === null;
}

/**
 * A small picture of something in Media. A photo fills the space, cut around the part of it
 * that's set to stay in sight. A see-through picture shows whole, on squares that say which
 * parts are see-through. A file is a drawing of a sheet, and so is a picture that has no
 * small version of itself to show.
 */
export function Thumbnail({ item, className = "" }: { item: MediaItem; className?: string }) {
  if (item.kind === "file" || !item.thumbUrl) {
    return (
      <span
        aria-hidden="true"
        className={`flex flex-col items-center justify-center gap-1 bg-sunken/60 text-muted ${className}`}
      >
        <Icon name={item.kind === "file" ? "pages" : "media"} className="size-7" />
        {item.kind === "file" && <span className="text-xs font-semibold tracking-wide">PDF</span>}
      </span>
    );
  }
  const whole = isSeeThrough(item);
  return (
    <img
      src={item.thumbUrl}
      alt=""
      loading="lazy"
      decoding="async"
      width={item.width ?? undefined}
      height={item.height ?? undefined}
      style={
        whole
          ? undefined
          : {
              backgroundColor: item.dominantColor ?? undefined,
              objectPosition: `${item.focalX * 100}% ${item.focalY * 100}%`,
            }
      }
      className={`${whole ? "checker object-contain p-[8%]" : "object-cover"} ${className}`}
    />
  );
}
