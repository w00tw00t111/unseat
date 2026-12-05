"use client";

// The deploy section, which opens once as it scrolls into view: a disc
// widens from the centre of its inset panel, then the words fade in, so no
// word is ever cut (see "The deploy section opening" in landing.css).
//
// Without JavaScript, or for people who ask for less motion, the section is
// simply open: the closed state is only set here, and only while the section
// is still below the screen, so nobody sees it close.

import { useEffect, useRef } from "react";

type IrisSectionProps = React.ComponentProps<"section">;

export function IrisSection({ children, ...props }: IrisSectionProps) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const section = ref.current;
    if (!section) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (section.getBoundingClientRect().top < window.innerHeight) return;

    section.dataset.iris = "closed";
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        section.dataset.iris = "open";
        observer.disconnect();
      },
      { threshold: 0.25 },
    );
    observer.observe(section);

    // A keyboard user tabbing into the section must see the focused link at
    // once, not after the animation: show everything straight away.
    const showNow = () => {
      section.dataset.iris = "shown";
      observer.disconnect();
    };
    section.addEventListener("focusin", showNow, { once: true });
    return () => {
      observer.disconnect();
      section.removeEventListener("focusin", showNow);
    };
  }, []);

  return (
    <section ref={ref} {...props}>
      {children}
    </section>
  );
}
