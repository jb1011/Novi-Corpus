import { Fragment } from "react";
import { cx } from "@/components/onboarding/primitives";
import { type LegalInline, legalTextBlocks } from "@/lib/legalBody/legalText";

const HEADING_CLASS = {
  1: "text-[15px] font-semibold leading-[1.4] text-ink",
  2: "text-[13.5px] font-semibold leading-[1.45] text-ink",
  3: "text-[13px] font-semibold leading-[1.5] text-ink",
} as const;

/**
 * A served legal text, formatted: each block of `legalTextBlocks` mapped to its element and nothing
 * else. Every string goes to React as a child or an attribute, so it is escaped, never read as
 * HTML. A text of one version never changes: a block's or an item's place is its identity.
 */
export function LegalText({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cx("flex flex-col gap-3", className)}>
      {legalTextBlocks(text).map((block, i) => {
        if (block.kind === "heading") {
          const Tag = block.level === 1 ? "h3" : block.level === 2 ? "h4" : "h5";
          return (
            <Tag key={i} className={HEADING_CLASS[block.level]}>
              <Inlines inlines={block.inlines} />
            </Tag>
          );
        }
        if (block.kind === "list") {
          return (
            <ul key={i} className="flex flex-col gap-2 text-[13px] leading-[1.6] text-ink">
              {block.items.map((item, j) => (
                <li key={j} className="flex gap-2.5">
                  <span aria-hidden className="mt-[8px] h-1 w-1 shrink-0 rounded-full bg-muted-2" />
                  <span>
                    <Inlines inlines={item} />
                  </span>
                </li>
              ))}
            </ul>
          );
        }
        return (
          <p key={i} className="whitespace-pre-wrap text-[13px] leading-[1.6] text-ink">
            <Inlines inlines={block.inlines} />
          </p>
        );
      })}
    </div>
  );
}

function Inlines({ inlines }: { inlines: readonly LegalInline[] }) {
  return inlines.map((inline, i) => {
    if (inline.kind === "strong") return <strong key={i}>{inline.text}</strong>;
    if (inline.kind === "link") {
      return (
        <a key={i} href={inline.href} target="_blank" rel="noopener noreferrer" className="underline">
          {inline.href}
        </a>
      );
    }
    return <Fragment key={i}>{inline.text}</Fragment>;
  });
}
