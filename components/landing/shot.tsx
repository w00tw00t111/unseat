// A real screenshot of the app, in the light and the dark version.
//
// The page follows the visitor's theme with a `dark` class on <html>, so both
// pictures are in the markup and CSS shows the matching one. Hidden lazy
// pictures are never downloaded, so a visitor fetches only one set.
// Each file comes at two widths; the browser picks the one its screen needs.

type ShotProps = {
  /** File name stem in public/landing, e.g. "inbox". */
  name: string;
  /** Width of the large file in pixels; the small one is half. */
  width: number;
  height: number;
  alt: string;
  /** How wide the picture shows on screen, for the browser's choice of file. */
  sizes: string;
  /** The first picture on screen: the browser fetches it before others. */
  priority?: boolean;
  className?: string;
};

export function Shot({ name, width, height, alt, sizes, priority = false, className = "" }: ShotProps) {
  const half = Math.round(width / 2);
  const srcSet = (mode: "light" | "dark") =>
    `/landing/${name}-${mode}-${half}.webp ${half}w, /landing/${name}-${mode}-${width}.webp ${width}w`;
  const common = {
    width,
    height,
    sizes,
    decoding: "async" as const,
    // Always lazy: the hidden twin is then never downloaded. A lazy picture
    // already on screen still loads at once.
    loading: "lazy" as const,
    fetchPriority: priority ? ("high" as const) : ("auto" as const),
  };
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- static files, already sized and compressed */}
      <img
        {...common}
        alt={alt}
        src={`/landing/${name}-light-${width}.webp`}
        srcSet={srcSet("light")}
        className={`block h-auto w-full dark:hidden ${className}`}
      />
      {/* eslint-disable-next-line @next/next/no-img-element -- the dark twin of the picture above */}
      <img
        {...common}
        alt={alt}
        src={`/landing/${name}-dark-${width}.webp`}
        srcSet={srcSet("dark")}
        className={`hidden h-auto w-full dark:block ${className}`}
      />
    </>
  );
}
