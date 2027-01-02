/**
 * The warm look of the public site (frontend/src/app/marketing.css), which the
 * design brief's screens use. Pairings checked there: white on cta 5.18:1,
 * ink on paper 11.3:1.
 */
export const colors = {
  paper: '#FFF7EA',
  ink: '#1F3B3A',
  mutedInk: '#4E615F',
  cta: '#C2410C',
  ctaPressed: '#9A3412',
  sage: '#DDEFE9',
  sun: '#FFD873',
  blush: '#FFE1D3',
  white: '#FFFFFF',
  /** Card and tab-bar edges. */
  line: '#E8E0D2',
  /** Input borders: mutedInk, over 3:1 against white and paper for a control's edge. */
  inputBorder: '#4E615F',
  error: '#9A3412',
} as const;

export const fonts = {
  regular: 'NunitoSans_400Regular',
  semibold: 'NunitoSans_600SemiBold',
  bold: 'NunitoSans_700Bold',
  extrabold: 'NunitoSans_800ExtraBold',
} as const;

export const space = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 } as const;

export const radius = { card: 24, input: 14, pill: 999 } as const;
