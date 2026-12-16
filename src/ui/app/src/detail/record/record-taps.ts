/**
 * A RECORD PAGE'S CONTROLS UNDER A FINGER. Every control on a feature or milestone page is drawn at
 * its desk size on a phone too (`pointer-coarse:min-h-0` undoes the app's 44px floor for touch,
 * `styles/theme-tokens.css`), and reaches 44px through an invisible `::before` area instead, so the
 * header, the cards and their rows do not grow (settings/page/blocks.tsx `TAP` is the pattern).
 */

/** A 32px button (the header's primary action, a card's Answer or Scaffold): 6px above and below. */
export const BUTTON_TAP = "relative pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-1.5 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']";

/** A 32px icon button in the header (⋯, Show details): 32px drawn, 44px every way under a finger. */
export const ICON_TAP = "relative pointer-coarse:size-8 pointer-coarse:min-h-0 pointer-coarse:min-w-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5 pointer-coarse:before:content-['']";

/** A 16px line of text that copies itself (an identifier): 14px above and below. */
export const LINE_TAP = "relative pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-[14px] pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']";
