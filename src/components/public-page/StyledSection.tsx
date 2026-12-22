/**
 * Section wrapper that honours a block's align/bg/paddingY in every
 * renderer. Wrap each rendered block with this (public page, draft
 * preview, editor canvas) instead of each renderer inventing its own
 * alignment/background handling — that split is why alignment and
 * section styles appeared not to work.
 *
 *   <StyledSection block={b} theme={theme} id={sectionId(b.type)}>
 *     {inner}
 *   </StyledSection>
 *
 * Card-level style: apply sectionStyleFor(block, theme).cardClassName
 * + .cardStyle to each card inside the section.
 */
import {
  sectionStyleFor, type PageBlock, type SectionThemeTokens,
} from "@/lib/urbis/generate";

export { sectionStyleFor };
export type { PageBlock, SectionThemeTokens };

export function StyledSection({ block, theme, id, className = "", children }: {
  block: PageBlock;
  theme: SectionThemeTokens;
  id?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const style = sectionStyleFor(block, theme);
  const padY = Number(block.paddingY);
  return (
    <div id={id} data-block-type={block.type} data-align={style.align}
      data-bg={style.bg} data-card-style={style.card}
      className={`scroll-mt-24 ${style.className} ${className}`}
      style={{
        ...style.style,
        ...(Number.isFinite(padY)
          ? { paddingTop: Math.max(0, Math.min(96, padY)),
              paddingBottom: Math.max(0, Math.min(96, padY)) }
          : {}),
      }}>
      {children}
    </div>
  );
}
