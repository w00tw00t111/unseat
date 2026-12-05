// The heading block every section opens with, so the page has one rhythm:
// a heading that names the thing, and one or two plain sentences under it.
// "wide" puts the sentence beside the heading on large screens, which saves
// height in sections whose screenshot needs the room.

type SectionHeadProps = {
  id: string;
  title: React.ReactNode;
  children?: React.ReactNode;
  wide?: boolean;
  className?: string;
};

export function SectionHead({ id, title, children, wide = false, className = "" }: SectionHeadProps) {
  return (
    <div className={`${wide ? "grid gap-4 lg:grid-cols-2 lg:items-start lg:gap-x-6" : "max-w-2xl"} ${className}`}>
      <h2 id={id} className="text-[2rem] leading-[1.08] text-balance sm:text-[2.75rem]">
        {title}
      </h2>
      {children ? <p className={`text-lg leading-relaxed text-muted-foreground text-pretty ${wide ? "" : "mt-4"}`}>{children}</p> : null}
    </div>
  );
}

/** The page's one container: 75rem of content, centred, with at least
 * 20px (32px from tablets up) of margin each side. Written as a width rather
 * than max-width plus padding, so the box's edges are the content's edges. */
export const WRAP = "wrap mx-auto w-[min(75rem,calc(100%-2.5rem))] md:w-[min(75rem,calc(100%-4rem))]";

/** At least one screen tall, content centred, so each section reads on its
 * own as the visitor scrolls. */
export const SCREEN = "flex min-h-svh flex-col justify-center";

/** For the container inside a SCREEN section: on phones, where a short
 * section has room to spare, the heading stays at the top and the rest sits at
 * the bottom, so the space between sections stays the same down the page. */
export const FILL = "max-md:flex max-md:flex-1 max-md:flex-col max-md:justify-between";
