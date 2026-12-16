export type EditionThemeId = 'standard' | 'professional' | 'developer';

export interface EditionThemePalette {
  id: EditionThemeId;
  label: string;
  primary: string;
  primaryRgb: string;
  primaryDark: string;
  primaryDarkRgb: string;
  primaryLight: string;
  primaryLightRgb: string;
  primaryOnDark: string;
  accentSoft: string;
  accentSubtle: string;
  brandGradient: string;
}

export const EDITION_THEME_STORAGE_KEY = 'zenter_edition_theme';

export const EDITION_THEMES: Record<EditionThemeId, EditionThemePalette> = {
  standard: {
    id: 'standard',
    label: 'Standard Edition',
    primary: '#4338ca',
    primaryRgb: '67 56 202',
    primaryDark: '#3730a3',
    primaryDarkRgb: '55 48 163',
    primaryLight: '#e0e7ff',
    primaryLightRgb: '224 231 255',
    primaryOnDark: '#a5b4fc',
    accentSoft: '#e0e7ff',
    accentSubtle: '#eef2ff',
    brandGradient: 'linear-gradient(180deg, #4338ca, #606eff)',
  },
  professional: {
    id: 'professional',
    label: 'Professional Edition',
    primary: '#2563eb',
    primaryRgb: '37 99 235',
    primaryDark: '#1d4ed8',
    primaryDarkRgb: '29 78 216',
    primaryLight: '#dbeafe',
    primaryLightRgb: '219 234 254',
    primaryOnDark: '#93c5fd',
    accentSoft: '#dbeafe',
    accentSubtle: '#eff6ff',
    brandGradient: 'linear-gradient(180deg, #2563eb, #60a5fa)',
  },
  developer: {
    id: 'developer',
    label: 'Developer Account',
    primary: '#1946ba',
    primaryRgb: '25 70 186',
    primaryDark: '#133694',
    primaryDarkRgb: '19 54 148',
    primaryLight: '#d9e4fc',
    primaryLightRgb: '217 228 252',
    primaryOnDark: '#93b4fd',
    accentSoft: '#d9e4fc',
    accentSubtle: '#edf2fd',
    brandGradient: 'linear-gradient(180deg, #1946ba, #3b6de8)',
  },
};

export function resolveEditionTheme(
  edition?: string | null,
  options?: { isDeveloper?: boolean }
): EditionThemeId {
  if (options?.isDeveloper) return 'developer';

  const raw = String(
    edition ||
      (typeof window !== 'undefined'
        ? localStorage.getItem(EDITION_THEME_STORAGE_KEY) ||
          localStorage.getItem('zenter_edition') ||
          localStorage.getItem('zenter_license_type')
        : '') ||
      'standard'
  )
    .trim()
    .toLowerCase();

  if (raw === 'developer' || raw === 'dev') return 'developer';
  if (raw === 'professional' || raw === 'advanced' || raw === 'pro') return 'professional';
  return 'standard';
}

export const applyEditionTheme = (
  edition?: string | null,
  options?: { isDeveloper?: boolean; persist?: boolean }
): EditionThemeId => {
  const themeId = resolveEditionTheme(edition, options);
  if (typeof window === 'undefined' || typeof document === 'undefined') return themeId;

  const palette = EDITION_THEMES[themeId];
  const root = document.documentElement;

  root.setAttribute('data-edition', themeId);
  root.style.setProperty('--color-primary', palette.primary);
  root.style.setProperty('--color-primary-rgb', palette.primaryRgb);
  root.style.setProperty('--color-primary-dark', palette.primaryDark);
  root.style.setProperty('--color-primary-dark-rgb', palette.primaryDarkRgb);
  root.style.setProperty('--color-primary-light', palette.primaryLight);
  root.style.setProperty('--color-primary-light-rgb', palette.primaryLightRgb);
  root.style.setProperty('--primary-on-dark', palette.primaryOnDark);

  // Keep ZDI core CSS tokens in lockstep with edition primary
  root.style.setProperty('--brand', palette.primary);
  root.style.setProperty('--brand-dark', palette.primaryDark);
  root.style.setProperty('--brand-light', palette.primaryOnDark);
  root.style.setProperty('--accent', palette.primary);
  root.style.setProperty('--accent-soft', palette.accentSoft);
  root.style.setProperty('--accent-subtle', palette.accentSubtle);
  root.style.setProperty('--brand-gradient', palette.brandGradient);

  // Sync browser theme-color meta tag & favicon fill
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', palette.primary);
  }
  const favicon = document.querySelector('link[rel="icon"]');
  if (favicon) {
    const encodedColor = encodeURIComponent(palette.primary);
    favicon.setAttribute(
      'href',
      `data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><rect width=%22100%22 height=%22100%22 rx=%2215%22 fill=%22${encodedColor}%22/><text x=%2250%%22 y=%2252%%22 text-anchor=%22middle%22 dominant-baseline=%22middle%22 fill=%22%23ffffff%22 style=%22font-size:52px;font-weight:800;font-family:sans-serif%22>Z</text></svg>`
    );
  }

  if (options?.persist !== false) {
    try {
      localStorage.setItem(EDITION_THEME_STORAGE_KEY, themeId);
    } catch {
      // Ignore storage quota issues
    }
  }

  window.dispatchEvent(new CustomEvent('editionThemeChanged', { detail: { themeId, palette } }));
  return themeId;
};
