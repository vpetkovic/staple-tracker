/**
 * A RECORD PAGE'S CONTROLS UNDER A FINGER. Every control on a feature or milestone page is drawn at
 * its desk size on a phone too (`pointer-coarse:min-h-0` undoes the app's 44px floor for touch,
 * `styles/theme-tokens.css`), and reaches 44px through an invisible `::before` area instead, so the
 * header, the cards and their rows do not grow (settings/page/blocks.tsx `TAP` is the pattern).
 */

/**
 * A button of any height under 44px (the header's primary action, Answer, Scaffold, Review): a 44px
 * area centred on it. Centred and sized, not inset, because an absolute box is measured from inside
 * a bordered button's border: an inset would come out 2px short on an outline button.
 */
export const BUTTON_TAP = "relative pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:top-[calc(50%-22px)] pointer-coarse:before:h-11 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']";

/** A 32px icon button in the header (⋯, Show details): 32px drawn, 44px every way under a finger. */
export const ICON_TAP = "relative pointer-coarse:size-8 pointer-coarse:min-h-0 pointer-coarse:min-w-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5 pointer-coarse:before:content-['']";

/**
 * A 16px line of text that copies itself (an identifier): a 44px area centred on it. Its line is
 * 44px under a finger (`IDENTIFIERS_LINE`), so the area never reaches into a chip line wrapped under it.
 */
export const LINE_TAP = "relative pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:top-[calc(50%-22px)] pointer-coarse:before:h-11 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']";

/** The identifiers' line under a finger: 44px, the reach of the identifiers in it. */
export const IDENTIFIERS_LINE = "pointer-coarse:min-h-11";
