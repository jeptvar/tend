import { escapeHtml } from "../content/render-doc.ts";
import { type Media, mediaWidths, variantUrl } from "../media/library.ts";

// Pictures are stored as placeholders naming them (PLAN.md §8), written by the document
// renderer or the theme's {% image %} tag, and become real ones only when a page is shown.
// Everything people type is escaped before it gets here, so only Tend's own markup matches.
const MEDIA_PLACEHOLDER = /<tend-image((?: [a-z-]+="[^"<>]*")*)><\/tend-image>/g;
const ATTRIBUTE = / ([a-z-]+)="([^"<>]*)"/g;
/**
 * A picture's address on its own, from a theme's img_url and srcset filters. Only where an
 * attribute's value starts, which nothing that's been escaped can look like.
 */
const ADDRESS_PLACEHOLDER = /(?<==")tend:(img|srcset):([0-9a-f-]{36})(?::(\d{1,5}))?/g;
/** Pictures as wide as the words, one after another, put together by the document renderer. */
const GALLERY_PLACEHOLDER =
  /<tend-gallery>((?:<tend-image(?: [a-z-]+="[^"<>]*")*><\/tend-image>)+)<\/tend-gallery>/g;
export const BUSINESS_PLACEHOLDER = "<tend-business></tend-business>";

/** How wide each kind of picture is shown, to match the theme, so phones get small files. */
const SIZES: Record<string, string> = {
  normal: "(min-width: 46rem) 42rem, 100vw",
  half: "(min-width: 82rem) 41rem, (min-width: 46rem) 52vw, 100vw",
  wide: "(min-width: 82rem) 76rem, 100vw",
  full: "100vw",
  card: "(min-width: 82rem) 24rem, (min-width: 46rem) 46vw, 100vw",
  cover: "(min-width: 82rem) 76rem, 100vw",
  // One of two side by side. Each in a gallery is given its own, from the rest of its row.
  gallery: "(min-width: 82rem) 38rem, (min-width: 46rem) 50vw, 100vw",
  // In one of the parts of a Side by side section, which are as wide as a post's card.
  item: "(min-width: 82rem) 24rem, (min-width: 46rem) 46vw, 100vw",
  // A drawing or a logo in a part, which is given its own, from how tall it's shown.
  mark: "8rem",
  // Whoever a Big quote quotes, small and round.
  face: "5rem",
};
/** Pictures in the text, which get a frame and can have a caption. */
const IN_TEXT = new Set(["normal", "half", "wide", "full", "gallery", "item", "mark", "face"]);

/**
 * Pictures side by side are as tall as each other in a row, and uncropped, so a row of wide
 * ones holds fewer than a row of tall ones. These are Meadow's, in pixels: the wide column at
 * its widest, the gap between pictures, and the height a row aims for, which looks like a row
 * of pictures rather than a strip or a wall. On a phone they're one under another.
 */
const ROW_WIDTH = 1216;
const ROW_GAP = 24;
const ROW_HEIGHT = 360;
const MOST_IN_A_ROW = 4;
/** No row is taller than this many rem, in Meadow: a row of two tall ones is kept narrower. */
const TALLEST_ROW_REM = 38;
/**
 * Meadow's column of words, in pixels. A picture narrower than it isn't stretched to fill it,
 * and isn't stretched to fill a place in a row either: it stays on its own, at its own size.
 */
const WORDS_WIDTH = 672;
const LOGO_HEIGHT_PX = 48;
/**
 * In one of a section's parts, a photo fills the top of its card, cropped to one shape. A picture
 * narrower than a part is, or one with see-through parts, is a drawing or a logo: it's shown
 * whole and no taller than this, Meadow's 4.5rem, rather than blown up and cropped.
 */
const PART_WIDTH = 384;
const MARK_HEIGHT_PX = 72;
/** The size browsers that ignore srcset get. */
const FALLBACK_WIDTH = 960;

function attributesOf(text: string): Map<string, string> {
  return new Map([...text.matchAll(ATTRIBUTE)].map((match) => [match[1] ?? "", match[2] ?? ""]));
}

/** The pictures a page shows, for one lookup. */
export function mediaPlaceholderIds(html: string): string[] {
  const ids = new Set<string>();
  for (const match of html.matchAll(MEDIA_PLACEHOLDER)) {
    const id = attributesOf(match[1] ?? "").get("data-id");
    if (id) ids.add(id);
  }
  for (const match of html.matchAll(ADDRESS_PLACEHOLDER)) ids.add(match[2] as string);
  return [...ids];
}

export function imageUrl(id: string, width: number): string {
  return `tend:img:${id}:${Math.min(99_999, Math.max(1, Math.floor(width)))}`;
}

export function imageSrcset(id: string): string {
  return `tend:srcset:${id}`;
}

/**
 * What a picture says to someone who can't see it. Marked decorative where it's placed, it
 * says nothing. Words given where it's placed, like the site's name the theme gives its logo,
 * win over Media's; only without them does Media's own decorative mark or description count.
 */
function altText(attributes: Map<string, string>, item: Media): string {
  if (attributes.has("data-decorative")) return "";
  const given = attributes.get("data-alt");
  if (given !== undefined) return given;
  return item.decorative === 1 ? "" : escapeHtml(item.alt ?? "");
}

/** Where a cropped picture is placed: nothing for the middle, which is where it goes anyway. */
export function focalPosition(item: Pick<Media, "focalX" | "focalY">): string {
  const percent = (value: number) => `${Math.round(Math.min(1, Math.max(0, value)) * 1000) / 10}%`;
  if (item.focalX === 0.5 && item.focalY === 0.5) return "";
  return `object-position:${percent(item.focalX)} ${percent(item.focalY)}`;
}

function srcsetOf(item: Media, widths: number[], origin: string): string {
  return widths.map((width) => `${origin}${variantUrl(item, width)} ${width}w`).join(", ");
}

/** A picture there is to show: not gone, not in the Trash, and with its sizes made. */
function showable(item: Media | undefined): item is Media & { width: number; height: number } {
  return (
    item?.kind === "image" &&
    item.trashedAt === null &&
    Boolean(item.width) &&
    Boolean(item.height) &&
    mediaWidths(item).length > 0
  );
}

/** Its width over its height, as a theme is given it. */
function ratioOf(item: { width: number; height: number }): number {
  return Math.round((item.width / item.height) * 10_000) / 10_000;
}

/**
 * How many pictures go in each row, given each one's width over its height, in order. Of every
 * way to split them, it's the one whose rows come closest to ROW_HEIGHT, which keeps a picture
 * from being left by itself in the last row, blown up across the width.
 */
export function galleryRows(ratios: readonly number[]): number[] {
  const best: { cost: number; rows: number[] }[] = [{ cost: 0, rows: [] }];
  for (let end = 1; end <= ratios.length; end++) {
    let pick = { cost: Number.POSITIVE_INFINITY, rows: [] as number[] };
    for (let size = 1; size <= Math.min(MOST_IN_A_ROW, end); size++) {
      const before = best[end - size] as { cost: number; rows: number[] };
      const sum = ratios.slice(end - size, end).reduce((total, ratio) => total + ratio, 0);
      const height = (ROW_WIDTH - (size - 1) * ROW_GAP) / sum;
      const cost = before.cost + ((height - ROW_HEIGHT) / ROW_HEIGHT) ** 2;
      if (cost < pick.cost) pick = { cost, rows: [...before.rows, size] };
    }
    best.push(pick);
  }
  return best[ratios.length]?.rows ?? [];
}

interface Placed {
  attributes: Map<string, string>;
  ratio: number;
}

/**
 * Pictures put together, as the page is shown. One that's gone or in the Trash is left out,
 * as it is anywhere. A small one, narrower than the words, stands on its own and keeps those
 * either side of it apart. Two or more left together are put in rows; one left alone is a
 * picture as wide as the words again.
 */
function arrange(inner: string, found: ReadonlyMap<string, Media>): string {
  const parts: string[] = [];
  let together: Placed[] = [];
  const close = () => {
    if (together.length > 1) parts.push(inRows(together));
    else parts.push(...together.map(({ attributes }) => placeholderOf(attributes)));
    together = [];
  };
  for (const match of inner.matchAll(MEDIA_PLACEHOLDER)) {
    const attributes = attributesOf(match[1] ?? "");
    const item = found.get(attributes.get("data-id") ?? "");
    if (!showable(item)) continue;
    if (item.width >= WORDS_WIDTH) {
      together.push({ attributes, ratio: ratioOf(item) });
    } else {
      close();
      parts.push(placeholderOf(attributes));
    }
  }
  close();
  return parts.join("");
}

/**
 * Pictures side by side, in rows. A picture's share of its row is its width over its height
 * over the row's, so it's given sizes for that share.
 */
function inRows(pictures: readonly Placed[]): string {
  const rows: string[] = [];
  let start = 0;
  for (const count of galleryRows(pictures.map((picture) => picture.ratio))) {
    const row = pictures.slice(start, start + count);
    start += count;
    const sum = row.reduce((total, picture) => total + picture.ratio, 0);
    const across = Math.min(ROW_WIDTH / 16, sum * TALLEST_ROW_REM) - ((count - 1) * ROW_GAP) / 16;
    const placeholders = row.map(({ attributes, ratio }) => {
      const share = ratio / sum;
      const changed = new Map(attributes);
      changed.set("data-size", "gallery");
      changed.set(
        "data-sizes",
        `(min-width: 82rem) ${Math.ceil(across * share)}rem, (min-width: 46rem) ${Math.ceil(100 * share)}vw, 100vw`,
      );
      return placeholderOf(changed);
    });
    rows.push(
      `<div class="t-gallery-row" style="--tend-row:${Math.round(sum * 10_000) / 10_000}">${placeholders.join("")}</div>`,
    );
  }
  return `<div class="t-gallery">${rows.join("")}</div>`;
}

/** A placeholder again, from attributes that were read from one, so already escaped. */
function placeholderOf(attributes: ReadonlyMap<string, string>): string {
  const parts = [...attributes].map(([name, value]) => `${name}="${value}"`);
  return `<tend-image ${parts.join(" ")}></tend-image>`;
}

export interface ResolveOptions {
  /** Put in front of every address, for feeds and other places that need full ones. */
  origin?: string;
}

/**
 * Turns picture placeholders into real pictures, with the sizes the browser picks from.
 * A picture that's gone, or in the Trash, leaves nothing behind, caption and all. The
 * first one that isn't the logo is probably the biggest thing on screen, so it's fetched
 * straight away; the rest wait until they're nearly scrolled to.
 */
export function resolveMediaPlaceholders(
  html: string,
  found: ReadonlyMap<string, Media>,
  options: ResolveOptions = {},
): string {
  const origin = options.origin ?? "";
  let first = true;
  const addressed = html.replace(
    ADDRESS_PLACEHOLDER,
    (_, kind: string, id: string, wanted: string | undefined) => {
      const item = found.get(id);
      if (item?.kind !== "image" || item.trashedAt !== null) return "";
      const widths = mediaWidths(item);
      if (kind === "srcset") return srcsetOf(item, widths, origin);
      // The smallest that's big enough, or else the biggest there is.
      const width = widths.find((each) => each >= Number(wanted)) ?? widths.at(-1);
      return width === undefined ? "" : `${origin}${variantUrl(item, width)}`;
    },
  );
  const arranged = addressed.replace(GALLERY_PLACEHOLDER, (_, inner: string) =>
    arrange(inner, found),
  );
  return arranged.replace(MEDIA_PLACEHOLDER, (_, text: string) => {
    const attributes = attributesOf(text);
    const item = found.get(attributes.get("data-id") ?? "");
    if (!showable(item)) return "";
    const widths = mediaWidths(item);

    const requested = attributes.get("data-size") ?? "normal";
    const known = requested === "logo" || requested in SIZES ? requested : "normal";
    // Media keeps no colour for a picture with see-through parts, which is how one is told.
    const size =
      known === "item" && (item.width < PART_WIDTH || !item.dominantColor) ? "mark" : known;
    const alt = altText(attributes, item);
    const fallback = widths.filter((width) => width <= FALLBACK_WIDTH).pop() ?? widths[0];
    const src = `${origin}${variantUrl(item, fallback as number)}`;
    const srcset = srcsetOf(item, widths, origin);
    const sizes =
      attributes.get("data-sizes") ??
      (size === "logo"
        ? `${Math.round((LOGO_HEIGHT_PX * item.width) / item.height)}px`
        : size === "mark"
          ? `${Math.min(item.width, Math.round((MARK_HEIGHT_PX * item.width) / item.height))}px`
          : (SIZES[size] as string));
    const asked = attributes.get("data-priority");
    const eager = asked ? asked === "high" : first && size !== "logo";
    if (size !== "logo") first = false;
    const priority = eager ? ' fetchpriority="high"' : size === "logo" ? "" : ' loading="lazy"';
    // A colour to show while it loads. Media keeps none for a picture with see-through parts,
    // and the logo never gets one, so the header always shows through it. Where a theme crops a
    // picture to fit, its focal point stays in sight.
    const style = [
      item.dominantColor && size !== "logo" ? `background-color:${item.dominantColor}` : "",
      size !== "logo" ? focalPosition(item) : "",
    ].filter(Boolean);
    const background = style.length > 0 ? ` style="${style.join(";")}"` : "";
    const className = IN_TEXT.has(size) ? "" : ` class="t-img-${size}"`;
    const image = `<img${className} src="${src}" srcset="${srcset}" sizes="${sizes}" width="${item.width}" height="${item.height}" alt="${alt}"${priority} decoding="async"${background}>`;
    if (!IN_TEXT.has(size)) return image;

    const caption = attributes.get("data-caption") ?? "";
    const credit = item.credit ? `<span class="t-credit">${escapeHtml(item.credit)}</span>` : "";
    const words = [caption, credit].filter(Boolean).join(" ");
    // Beside others, its width over its height is what makes the row as tall as each other.
    const shape = size === "gallery" ? ` style="--tend-ratio:${ratioOf(item)}"` : "";
    return `<figure class="t-image t-size-${size}"${shape}>${image}${words ? `<figcaption>${words}</figcaption>` : ""}</figure>`;
  });
}

/** The placeholder for one picture, for the theme's {% image %} tag. */
export function imagePlaceholder(input: {
  id: string;
  size: string;
  alt?: string | null;
  decorative?: boolean;
  /** How wide it's shown, as the sizes attribute says it. */
  sizes?: string | null;
  /** Whether it's fetched first, or only when nearly on screen. Null decides by itself. */
  priority?: boolean | null;
}): string {
  const parts = [`data-id="${escapeHtml(input.id)}"`, `data-size="${escapeHtml(input.size)}"`];
  if (input.sizes) parts.push(`data-sizes="${escapeHtml(input.sizes)}"`);
  if (typeof input.priority === "boolean") {
    parts.push(`data-priority="${input.priority ? "high" : "low"}"`);
  }
  if (input.alt) parts.push(`data-alt="${escapeHtml(input.alt)}"`);
  if (input.decorative) parts.push('data-decorative=""');
  return `<tend-image ${parts.join(" ")}></tend-image>`;
}
