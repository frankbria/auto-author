import { readFileSync } from 'fs';
import { join } from 'path';

import { WCAG_AA_NORMAL_TEXT, contrastRatio, hexToRgb } from './helpers/contrast';
import { themeColor } from './helpers/palette';
import { FRONTEND_ROOT } from './helpers/sources';

/**
 * The marketing pages (landing, pricing) wear their own warm, always-light
 * palette: `--color-ink`, `--color-cta` and friends in globals.css, used under
 * the `.marketing` wrapper. These pin every text/background pairing those pages
 * use, so a later tweak of one hex value cannot quietly drop a pairing below
 * WCAG 2.1 AA.
 */

function hex(name: string): [number, number, number] {
  const value = themeColor(name);
  if (!value || !/^#[0-9a-fA-F]{6}$/.test(value)) {
    throw new Error(`\`--color-${name}\` in globals.css is not a 6-digit hex literal: ${value}`);
  }
  return hexToRgb(value);
}

const WHITE: [number, number, number] = [255, 255, 255];
const BACKGROUNDS = ['paper', 'sage', 'sun', 'blush'] as const;

describe('marketing palette contrast', () => {
  it.each(['ink', 'muted-ink', 'cta-deep'])('%s text passes AA on white and every band', (fg) => {
    expect(contrastRatio(hex(fg), WHITE)).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
    for (const bg of BACKGROUNDS) {
      expect(contrastRatio(hex(fg), hex(bg))).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
    }
  });

  it.each(['cta', 'cta-deep'])('white button text passes AA on %s', (bg) => {
    expect(contrastRatio(WHITE, hex(bg))).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
  });

  it('cta as text passes AA on paper and white, the only places it is used as text', () => {
    expect(contrastRatio(hex('cta'), hex('paper'))).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
    expect(contrastRatio(hex('cta'), WHITE)).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
  });

  it('marketing markup never uses the app palette or dark-mode variants', () => {
    const files = [
      'src/app/page.tsx',
      'src/app/pricing/page.tsx',
      'src/components/marketing/MarketingHeader.tsx',
      'src/components/marketing/PricingPlans.tsx',
      'src/components/marketing/ScreenshotGallery.tsx',
      'src/components/marketing/HeroIllustration.tsx',
    ];
    for (const file of files) {
      const source = readFileSync(join(FRONTEND_ROOT, file), 'utf8');
      expect({ file, primary: /\b(?:bg|text|border|ring|fill|stroke|from|to)-primary\b/.test(source) }).toEqual({ file, primary: false });
      expect({ file, dark: /\bdark:[a-z]/.test(source) }).toEqual({ file, dark: false });
      // cta as text is only safe on paper and white.
      expect({ file, ctaText: /\btext-cta\b(?!-)/.test(source) }).toEqual({ file, ctaText: false });
    }
  });
});
