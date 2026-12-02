import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { display } from "../../data/site";

type CollapsibleProps = {
  children: ReactNode;
  /**
   * How much shows while closed. A number is a count of lines of the
   * wrapper's own text (`2` → two lines, `0` → fully hidden); a string is any
   * CSS length (`"6rem"`).
   */
  peek: number | string;
  /**
   * Fold at all? Defaults to the site-wide `display.collapseLongDetails`.
   * Pass `enabled` (or `enabled={false}`) to override it for one block.
   * When off, the wrapper still renders — same classes, same layout — so
   * switching it never shifts anything else on the page.
   */
  enabled?: boolean;
  /** Fade the last visible line, for a peek that cuts through running text. */
  fade?: boolean;
  className?: string;
  moreLabel?: string;
  lessLabel?: string;
};

/**
 * Detail that opens on demand.
 *
 * Usage — wrap whatever should fold, and put spacing on the wrapper:
 *
 *   <Collapsible peek={2} fade className="mt-3 leading-relaxed">
 *     <p>Long description…</p>
 *   </Collapsible>
 *
 * Turn folding on for the whole site in `src/data/site.ts`
 * (`display.collapseLongDetails`), or for a single block with `enabled`.
 *
 * The clipped content stays in the DOM (and in the prerendered HTML), so
 * nothing is removed from the page — it is only folded. Without JS the clip
 * never applies; see `.collapsible` in index.css.
 *
 * The open/closed attribute and the animated height are written imperatively
 * rather than through React state, because the height has to be animated
 * between measured pixel values and then released back to `auto` — a value
 * React would otherwise overwrite on the next render.
 */
export function Collapsible(props: CollapsibleProps) {
  const { enabled = display.collapseLongDetails, children, className = "" } = props;
  if (!enabled) return <div className={className}>{children}</div>;
  return <Folding {...props} />;
}

/** Split out so the hooks only exist where folding is actually on. */
function Folding({
  children,
  peek,
  fade = false,
  className = "",
  moreLabel = "Show more",
  lessLabel = "Show less",
}: CollapsibleProps) {
  const id = useId();
  // `lh` is the wrapper's own line height, so "two lines" stays two lines
  // whatever the font size or leading.
  const peekLength = typeof peek === "number" ? `calc(${peek} * 1lh)` : peek;
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  /** Content that already fits inside the peek gets no control at all. */
  const [needed, setNeeded] = useState(true);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const check = () => {
      if (el.hasAttribute("data-open") && el.dataset.forced === undefined) {
        return;
      }
      // Measure against the closed state, whatever state we are in.
      el.removeAttribute("data-open");
      const fits = el.scrollHeight <= el.clientHeight + 1;
      if (fits) {
        el.setAttribute("data-open", "");
        el.dataset.forced = "";
      } else {
        delete el.dataset.forced;
      }
      setNeeded(!fits);
    };

    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const toggle = () => {
    const el = ref.current;
    if (!el) return;

    const settle = (next: boolean) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        el.removeEventListener("transitionend", onEnd);
        el.style.height = "";
        if (!next) el.removeAttribute("data-open");
      };
      const onEnd = (event: TransitionEvent) => {
        if (event.target === el && event.propertyName === "height") finish();
      };
      el.addEventListener("transitionend", onEnd);
      // A transition that never starts (equal values, reduced motion edge
      // cases) never ends either; do not leave a fixed pixel height behind.
      window.setTimeout(finish, 520);
    };

    if (!open) {
      el.style.height = `${el.clientHeight}px`;
      el.setAttribute("data-open", "");
      void el.offsetHeight;
      el.style.height = `${el.scrollHeight}px`;
      settle(true);
    } else {
      el.style.height = `${el.scrollHeight}px`;
      void el.offsetHeight;
      el.style.height = peekLength;
      settle(false);
    }

    setOpen(!open);
  };

  return (
    <>
      <div
        id={id}
        ref={ref}
        className={`collapsible ${className}`}
        style={{ ["--peek" as string]: peekLength }}
        {...(fade ? { "data-fade": "" } : {})}
      >
        {children}
      </div>
      {needed ? (
        <button
          type="button"
          className="collapsible-toggle"
          aria-expanded={open}
          aria-controls={id}
          onClick={toggle}
        >
          <span aria-hidden="true" className="collapsible-toggle-glyph">
            +
          </span>
          {open ? lessLabel : moreLabel}
        </button>
      ) : null}
    </>
  );
}
