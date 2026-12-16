import { getActiveCompanyId } from './helpers';

export type InvoiceTemplateId =
  | 'classic-crimson'
  | 'executive-banner'
  | 'modern-minimal'
  | 'corporate-stripe'
  | 'tally-ledger'
  | 'bold-obsidian'
  | 'compact-retail'
  | 'editorial-serif'
  | 'split-sidebar'
  | 'clean-grid';

export type InvoiceFontId =
  | 'ubuntu'
  | 'plus-jakarta'
  | 'dm-sans'
  | 'ibm-plex'
  | 'merriweather'
  | 'jetbrains-mono';

export type InvoiceFontSize = 'compact' | 'standard' | 'large';
export type InvoiceTableStyle = 'bordered' | 'striped' | 'minimal';
export type InvoiceHeaderStyle = 'solid' | 'tinted' | 'outline';
export type InvoiceCornerStyle = 'sharp' | 'subtle' | 'rounded';

export interface InvoiceThemeConfig {
  templateId: InvoiceTemplateId;
  accentColor: string;
  fontFamily: InvoiceFontId;
  fontSize: InvoiceFontSize;
  tableStyle: InvoiceTableStyle;
  headerStyle: InvoiceHeaderStyle;
  cornerStyle: InvoiceCornerStyle;
  showBankDetails: boolean;
  showAmountInWords: boolean;
  showSignatureBox: boolean;
  showTermsFooter: boolean;
  footerNote: string;
}

export interface InvoiceTemplateDefinition {
  id: InvoiceTemplateId;
  name: string;
  tagline: string;
  category: string;
  defaultAccent: string;
  defaultFont: InvoiceFontId;
  defaultTableStyle: InvoiceTableStyle;
  defaultHeaderStyle: InvoiceHeaderStyle;
  defaultCornerStyle: InvoiceCornerStyle;
  defaultFontSize: InvoiceFontSize;
}

export interface InvoiceFontOption {
  id: InvoiceFontId;
  label: string;
  category: string;
  cssFamily: string;
  monoFamily: string;
}

export const INVOICE_FONT_OPTIONS: InvoiceFontOption[] = [
  {
    id: 'plus-jakarta',
    label: 'Plus Jakarta Sans',
    category: 'Modern Geometric',
    cssFamily: "'Plus Jakarta Sans', 'Segoe UI', sans-serif",
    monoFamily: "'JetBrains Mono', ui-monospace, monospace"
  },
  {
    id: 'ubuntu',
    label: 'Ubuntu',
    category: 'ZenterPrime Native',
    cssFamily: "'Ubuntu', 'Segoe UI', sans-serif",
    monoFamily: "'JetBrains Mono', ui-monospace, monospace"
  },
  {
    id: 'dm-sans',
    label: 'DM Sans',
    category: 'Clean Editorial',
    cssFamily: "'DM Sans', 'Segoe UI', sans-serif",
    monoFamily: "'JetBrains Mono', ui-monospace, monospace"
  },
  {
    id: 'ibm-plex',
    label: 'IBM Plex Sans',
    category: 'Corporate Precision',
    cssFamily: "'IBM Plex Sans', 'Segoe UI', sans-serif",
    monoFamily: "'JetBrains Mono', ui-monospace, monospace"
  },
  {
    id: 'merriweather',
    label: 'Merriweather',
    category: 'Classic Formal Serif',
    cssFamily: "'Merriweather', Georgia, serif",
    monoFamily: "'JetBrains Mono', ui-monospace, monospace"
  },
  {
    id: 'jetbrains-mono',
    label: 'JetBrains Mono',
    category: 'Ledger Monospace',
    cssFamily: "'JetBrains Mono', ui-monospace, monospace",
    monoFamily: "'JetBrains Mono', ui-monospace, monospace"
  }
];

export const INVOICE_COLOR_SWATCHES: Array<{ name: string; hex: string }> = [
  { name: 'Classic Crimson', hex: '#D32F2F' },
  { name: 'Standard Indigo', hex: '#4338CA' },
  { name: 'Royal Blue', hex: '#2563EB' },
  { name: 'Deep Navy', hex: '#1E3A8A' },
  { name: 'Forest Green', hex: '#15803D' },
  { name: 'Deep Teal', hex: '#0F766E' },
  { name: 'Slate Charcoal', hex: '#1E293B' },
  { name: 'Royal Burgundy', hex: '#881337' },
  { name: 'Warm Amber', hex: '#B45309' },
  { name: 'Deep Violet', hex: '#6D28D9' },
  { name: 'Steel Cyan', hex: '#0369A1' },
  { name: 'Terracotta', hex: '#C2410C' }
];

export const INVOICE_TEMPLATES: InvoiceTemplateDefinition[] = [
  {
    id: 'classic-crimson',
    name: 'Classic GST',
    tagline: 'Split company header, boxed party grid, solid tax table',
    category: 'Classic',
    defaultAccent: '#D32F2F',
    defaultFont: 'plus-jakarta',
    defaultTableStyle: 'minimal',
    defaultHeaderStyle: 'solid',
    defaultCornerStyle: 'sharp',
    defaultFontSize: 'standard'
  },
  {
    id: 'executive-banner',
    name: 'Executive Banner',
    tagline: 'Full-width colored masthead with crisp white title & cards',
    category: 'Modern',
    defaultAccent: '#4338CA',
    defaultFont: 'plus-jakarta',
    defaultTableStyle: 'striped',
    defaultHeaderStyle: 'solid',
    defaultCornerStyle: 'subtle',
    defaultFontSize: 'standard'
  },
  {
    id: 'modern-minimal',
    name: 'Swiss Minimal',
    tagline: 'Editorial whitespace, top accent rule, clean hairline table',
    category: 'Minimal',
    defaultAccent: '#1E293B',
    defaultFont: 'dm-sans',
    defaultTableStyle: 'minimal',
    defaultHeaderStyle: 'outline',
    defaultCornerStyle: 'sharp',
    defaultFontSize: 'standard'
  },
  {
    id: 'corporate-stripe',
    name: 'Corporate Stripe',
    tagline: 'Signature left accent bar with structured metadata panel',
    category: 'Corporate',
    defaultAccent: '#2563EB',
    defaultFont: 'ibm-plex',
    defaultTableStyle: 'striped',
    defaultHeaderStyle: 'tinted',
    defaultCornerStyle: 'subtle',
    defaultFontSize: 'standard'
  },
  {
    id: 'tally-ledger',
    name: 'Traditional Ledger',
    tagline: 'Framed Indian GST accounting sheet with full cell grid',
    category: 'Accounting',
    defaultAccent: '#15803D',
    defaultFont: 'ibm-plex',
    defaultTableStyle: 'bordered',
    defaultHeaderStyle: 'tinted',
    defaultCornerStyle: 'sharp',
    defaultFontSize: 'compact'
  },
  {
    id: 'bold-obsidian',
    name: 'Obsidian Masthead',
    tagline: 'High-contrast dark header strip paired with vibrant accent',
    category: 'Executive',
    defaultAccent: '#0F766E',
    defaultFont: 'plus-jakarta',
    defaultTableStyle: 'striped',
    defaultHeaderStyle: 'solid',
    defaultCornerStyle: 'subtle',
    defaultFontSize: 'standard'
  },
  {
    id: 'compact-retail',
    name: 'Compact Commercial',
    tagline: 'High-density trade bill built for multi-item GST invoices',
    category: 'Trade',
    defaultAccent: '#B45309',
    defaultFont: 'ubuntu',
    defaultTableStyle: 'bordered',
    defaultHeaderStyle: 'solid',
    defaultCornerStyle: 'sharp',
    defaultFontSize: 'compact'
  },
  {
    id: 'editorial-serif',
    name: 'Prestige Formal',
    tagline: 'Centered formal letterhead with classic ruled dividers',
    category: 'Formal',
    defaultAccent: '#881337',
    defaultFont: 'merriweather',
    defaultTableStyle: 'minimal',
    defaultHeaderStyle: 'outline',
    defaultCornerStyle: 'sharp',
    defaultFontSize: 'standard'
  },
  {
    id: 'split-sidebar',
    name: 'Architectural Split',
    tagline: 'Tinted invoice meta panel with clean rounded party blocks',
    category: 'Modern',
    defaultAccent: '#1D4ED8',
    defaultFont: 'dm-sans',
    defaultTableStyle: 'striped',
    defaultHeaderStyle: 'tinted',
    defaultCornerStyle: 'rounded',
    defaultFontSize: 'standard'
  },
  {
    id: 'clean-grid',
    name: 'Precision Grid',
    tagline: 'Modular boxed GST layout with soft tinted section headers',
    category: 'Structured',
    defaultAccent: '#6D28D9',
    defaultFont: 'ibm-plex',
    defaultTableStyle: 'bordered',
    defaultHeaderStyle: 'tinted',
    defaultCornerStyle: 'subtle',
    defaultFontSize: 'standard'
  }
];

export const DEFAULT_INVOICE_THEME: InvoiceThemeConfig = {
  templateId: 'classic-crimson',
  accentColor: '#D32F2F',
  fontFamily: 'plus-jakarta',
  fontSize: 'standard',
  tableStyle: 'minimal',
  headerStyle: 'solid',
  cornerStyle: 'sharp',
  showBankDetails: true,
  showAmountInWords: true,
  showSignatureBox: true,
  showTermsFooter: false,
  footerNote: 'Certified that the particulars given above are true and correct. Subject to local jurisdiction.'
};

const STORAGE_PREFIX = 'zenter_invoice_theme_v1';

function getStorageKey(companyId?: string | null): string {
  const cid = companyId || getActiveCompanyId();
  return cid ? `${STORAGE_PREFIX}_${cid}` : `${STORAGE_PREFIX}_default`;
}

export function normalizeHexColor(input: string, fallback = '#4338CA'): string {
  const trimmed = String(input || '').trim();
  if (/^#[0-9A-Fa-f]{6}$/.test(trimmed)) return trimmed.toUpperCase();
  if (/^#[0-9A-Fa-f]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return fallback;
}

export function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex, '#4338CA').slice(1);
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [r, g, b];
}

export function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgbTuple(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function getTemplateById(id?: string | null): InvoiceTemplateDefinition {
  return INVOICE_TEMPLATES.find((t) => t.id === id) || INVOICE_TEMPLATES[0];
}

export function getFontById(id?: string | null): InvoiceFontOption {
  return INVOICE_FONT_OPTIONS.find((f) => f.id === id) || INVOICE_FONT_OPTIONS[0];
}

export function buildPresetForTemplate(
  templateId: InvoiceTemplateId,
  existing?: Partial<InvoiceThemeConfig>
): InvoiceThemeConfig {
  const tpl = getTemplateById(templateId);
  return {
    ...DEFAULT_INVOICE_THEME,
    ...existing,
    templateId: tpl.id,
    accentColor: tpl.defaultAccent,
    fontFamily: tpl.defaultFont,
    fontSize: tpl.defaultFontSize,
    tableStyle: tpl.defaultTableStyle,
    headerStyle: tpl.defaultHeaderStyle,
    cornerStyle: tpl.defaultCornerStyle
  };
}

export function loadInvoiceTheme(companyId?: string | null): InvoiceThemeConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_INVOICE_THEME };
  try {
    const raw =
      localStorage.getItem(getStorageKey(companyId)) ||
      localStorage.getItem(`${STORAGE_PREFIX}_default`);
    if (!raw) return { ...DEFAULT_INVOICE_THEME };
    const parsed = JSON.parse(raw) as Partial<InvoiceThemeConfig>;
    const tpl = getTemplateById(parsed.templateId);
    const font = getFontById(parsed.fontFamily);
    return {
      ...DEFAULT_INVOICE_THEME,
      ...parsed,
      templateId: tpl.id,
      accentColor: normalizeHexColor(parsed.accentColor || tpl.defaultAccent, tpl.defaultAccent),
      fontFamily: font.id
    };
  } catch {
    return { ...DEFAULT_INVOICE_THEME };
  }
}

export function saveInvoiceTheme(config: InvoiceThemeConfig, companyId?: string | null): InvoiceThemeConfig {
  const tpl = getTemplateById(config.templateId);
  const font = getFontById(config.fontFamily);
  const sanitized: InvoiceThemeConfig = {
    ...DEFAULT_INVOICE_THEME,
    ...config,
    templateId: tpl.id,
    accentColor: normalizeHexColor(config.accentColor, tpl.defaultAccent),
    fontFamily: font.id
  };

  if (typeof window !== 'undefined') {
    try {
      const payload = JSON.stringify(sanitized);
      localStorage.setItem(getStorageKey(companyId), payload);
      localStorage.setItem(`${STORAGE_PREFIX}_default`, payload);
      window.dispatchEvent(new CustomEvent('invoiceThemeChanged', { detail: sanitized }));
    } catch {
      // Ignore storage quota errors
    }
  }
  return sanitized;
}
