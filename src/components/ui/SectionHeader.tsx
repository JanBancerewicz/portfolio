import type { ReactNode } from "react";
import { Reveal } from "../motion/Reveal";

type SectionHeaderProps = {
  /** Two-digit section number, e.g. "02". */
  index: string;
  title: string;
  /** Short standfirst under the title. */
  lede?: ReactNode;
  /** Optional right-hand slot — a link, a count, a filter. */
  aside?: ReactNode;
};

/**
 * The recurring chapter masthead: a heavy rule across the full measure, then
 * the chapter's name as the largest thing in the header, with a quieter
 * standfirst beneath it.
 *
 * The name leads because it is what you scan for while scrolling. When the
 * name was a small eyebrow over a large standfirst, every section opened with
 * a paragraph and the page read as one undivided stream of text.
 */
export function SectionHeader({ index, title, lede, aside }: SectionHeaderProps) {
  return (
    <Reveal className="mb-12 md:mb-16">
      <div className="border-t-2 border-ink pt-5 md:pt-7">
        {/*
          `items-start` (not baseline): a multi-line aside's last-line baseline
          otherwise drops the whole block. `md:flex-nowrap` keeps the aside on
          the title's row from tablet up.
        */}
        <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-4 md:flex-nowrap">
          <h2 className="chapter-title min-w-0">
            <span className="chapter-index">{index}</span>
            {title}
          </h2>
          {aside ? (
            <div className="label shrink-0 leading-snug md:pt-2 md:text-right">
              {aside}
            </div>
          ) : null}
        </div>

        {lede ? <p className="chapter-lede mt-5 max-w-2xl md:mt-6">{lede}</p> : null}
      </div>
    </Reveal>
  );
}
