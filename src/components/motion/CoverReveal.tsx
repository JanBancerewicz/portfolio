import { animate, onScroll } from "animejs";
import { useEffect, useRef } from "react";
import { EASE_IN_OUT, prefersReducedMotion } from "../../lib/motion";

type CoverRevealProps = {
  src: string;
  alt: string;
  className?: string;
  /** Aspect ratio of the frame, e.g. "3 / 2". */
  ratio?: string;
  delay?: number;
  /** Wipe duration in ms. Default keeps the slower editorial reveal. */
  duration?: number;
  /**
   * Edge the image wipes in from.
   * `"bottom"` — up (default, Work / blog). `"left"` — left → right.
   */
  from?: "bottom" | "left";
};

/** Roughly how far, in px, a cover's width grows on hover. */
const HOVER_GROWTH_PX = 9;
/** Ceiling for small thumbnails, where 9px would be a large ratio. */
const HOVER_MAX_SCALE = 1.025;

/**
 * Image that wipes into view with `clip-path`, while the image itself settles
 * back from a slight over-scale — so the frame and its contents move at
 * different rates instead of arriving as one flat block.
 *
 * `clip-path` is driven through a numeric proxy rather than tweened as a
 * string, and both properties are composited, so this stays cheap with several
 * covers on screen.
 */
export function CoverReveal({
  src,
  alt,
  className = "",
  ratio = "3 / 2",
  delay = 0,
  duration = 900,
  from = "bottom",
}: CoverRevealProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const frame = frameRef.current;
    const image = imageRef.current;
    if (!frame || !image) return;

    if (prefersReducedMotion()) {
      frame.style.opacity = "0";
      const fade = animate(frame, {
        opacity: [0, 1],
        duration: 240,
        ease: "linear",
        autoplay: onScroll({
          target: frame,
          enter: "bottom-=48 top",
          repeat: false,
        }),
      });
      return () => void fade.revert();
    }

    // inset(top right bottom left) — one edge starts fully closed.
    frame.style.clipPath =
      from === "left" ? "inset(0 100% 0 0)" : "inset(0 0 100% 0)";

    const state = { cut: 100 };
    const wipe = animate(state, {
      cut: 0,
      duration,
      delay,
      ease: EASE_IN_OUT,
      onUpdate: () => {
        frame.style.clipPath =
          from === "left"
            ? `inset(0 ${state.cut}% 0 0)`
            : `inset(0 0 ${state.cut}% 0)`;
      },
      autoplay: onScroll({
        target: frame,
        enter: "bottom-=64 top",
        repeat: false,
      }),
    });

    const settle = animate(image, {
      scale: [1.12, 1],
      duration: Math.round(duration * 1.25),
      delay,
      ease: EASE_IN_OUT,
      autoplay: onScroll({
        target: frame,
        enter: "bottom-=64 top",
        repeat: false,
      }),
    });

    return () => {
      wipe.revert();
      settle.revert();
      frame.style.clipPath = "";
    };
  }, [delay, duration, from]);

  /**
   * Hover zoom by distance, not by ratio. A fixed `scale(1.035)` grows a
   * 300px thumbnail by 10px but the 1300px lead cover by 45px — which on the
   * big one reads as the whole page lurching. Sizing the scale so every cover
   * grows by about the same few pixels keeps the cue equally quiet everywhere.
   */
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const update = () => {
      const width = frame.clientWidth;
      if (!width) return;
      const scale = Math.min(1 + HOVER_GROWTH_PX / width, HOVER_MAX_SCALE);
      frame.style.setProperty("--cover-hover-scale", scale.toFixed(4));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={frameRef}
      className={`relative overflow-hidden bg-paper-sunken ${className}`}
      style={{ aspectRatio: ratio }}
    >
      {/* Hover scale lives on the wrapper so it never fights the inline
          transform Anime.js writes onto the image itself. */}
      <div className="size-full transition-transform duration-[700ms] ease-out group-hover:scale-(--cover-hover-scale)">
        <img
          ref={imageRef}
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          className="size-full object-cover"
        />
      </div>
    </div>
  );
}
