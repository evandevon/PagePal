// Display modes (colours and spacing), carried over from Word Helper, and
// the font students read and write in, chosen separately.
// Each mode is a CSS class on <body> (see app.css, "Display modes"), so the
// colours live in the stylesheet and this file only lists them. The font is
// set as --read-font on <body>, over the mode's.

export const DISPLAY_MODES = {
  dyslexia: {
    label: 'Yellow',
    desc: 'Soft yellow background, wide line spacing',
    font: 'opendyslexic',
  },
  regular: {
    label: 'White',
    desc: 'Standard view',
    font: 'arial',
  },
  highcontrast: {
    label: 'Black and white',
    desc: 'White text on black, for low vision or bright rooms',
    font: 'arial',
  },
  darkblue: {
    label: 'Dark blue',
    desc: 'Yellow text on dark blue',
    font: 'opendyslexic',
  },
  large: {
    label: 'Extra large',
    desc: 'Extra large text and very wide spacing, for younger students',
    font: 'opendyslexic',
  },
};

/**
 * Fonts for reading and writing answers. The NSW ones are the free
 * "Foundation Fonts for Australian Schools" (Edu NSW ACT, SIL Open Font
 * Licence), kept in fonts/.
 */
export const FONTS = {
  opendyslexic: { label: 'OpenDyslexic', css: "'OpenDyslexic', Arial, sans-serif" },
  arial: { label: 'Arial', css: 'Arial, sans-serif' },
  foundation: { label: 'NSW Foundation', css: "'Edu NSW ACT Foundation', Arial, sans-serif" },
  precursive: { label: 'NSW Foundation pre-cursive', css: "'Edu NSW ACT Hand Pre', Arial, sans-serif" },
  cursive: { label: 'NSW Foundation cursive', css: "'Edu NSW ACT Cursive', Arial, sans-serif" },
};

/** The font to use: the one chosen, or (never chosen) the one the colour mode used to come with. */
export function fontKey(chosen, mode) {
  if (FONTS[chosen]) return chosen;
  return (DISPLAY_MODES[mode] && DISPLAY_MODES[mode].font) || 'opendyslexic';
}

export function applyFont(key) {
  const k = FONTS[key] ? key : 'opendyslexic';
  document.body.style.setProperty('--read-font', FONTS[k].css);
  document.body.dataset.font = k;
  return k;
}

export function applyDisplayMode(key) {
  const mode = DISPLAY_MODES[key] ? key : 'dyslexia';
  const body = document.body;
  Object.keys(DISPLAY_MODES).forEach(k => body.classList.remove('mode-' + k));
  body.classList.add('mode-' + mode);
  // Keep the browser chrome (iPad status bar, Android toolbar) in step.
  const dark = mode === 'highcontrast' || mode === 'darkblue';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#07101E' : '#1D9E75';
  return mode;
}
