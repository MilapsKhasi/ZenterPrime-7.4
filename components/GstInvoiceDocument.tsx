import React from 'react';
import {
  type InvoiceThemeConfig,
  getFontById,
  hexToRgba
} from '../utils/invoiceTheme';

export interface GstInvoiceLineItem {
  name: string;
  hsn: string;
  qty: number;
  rate: number;
  amount: number;
  taxRate: number;
  cgst: number;
  sgst: number;
  igst: number;
  subtotal: number;
}

export interface GstInvoiceCharge {
  name: string;
  amount: number;
  type?: string;
}

export interface GstInvoiceDocumentData {
  docTitle: string;
  companyName: string;
  companyAddress: string;
  companyPhone: string;
  companyGstin: string;
  hasGstin: boolean;
  customerName: string;
  customerAddress: string;
  customerPhone: string;
  customerGstin: string;
  customerStateCountry: string;
  shipToName: string;
  shipToAddress: string;
  invoiceNo: string;
  invoiceDate: string;
  poNumber: string;
  isInterState: boolean;
  items: GstInvoiceLineItem[];
  totalQty: number;
  totalAmount: number;
  totalCgst: number;
  totalSgst: number;
  totalIgst: number;
  totalSubtotal: number;
  appliedCharges: GstInvoiceCharge[];
  taxableVal: number;
  gstVal: number;
  grandTotalVal: number;
  bankName: string;
  bankHolder: string;
  bankAccount: string;
  bankIfsc: string;
}

export function numberToWords(num: number): string {
  if (isNaN(num) || num === 0) return 'Rupees Zero only.';

  const a = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'
  ];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const inWords = (n: number): string => {
    if (n < 20) return a[n];
    if (n < 100) return b[Math.floor(n / 10)] + (n % 10 !== 0 ? ' ' + a[n % 10] : '');
    if (n < 1000) return a[Math.floor(n / 100)] + ' Hundred' + (n % 100 !== 0 ? ' ' + inWords(n % 100) : '');
    if (n < 100000) return inWords(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 !== 0 ? ' ' + inWords(n % 1000) : '');
    if (n < 10000000) return inWords(Math.floor(n / 100000)) + ' Lakh' + (n % 100000 !== 0 ? ' ' + inWords(n % 100000) : '');
    return inWords(Math.floor(n / 10000000)) + ' Crore' + (n % 10000000 !== 0 ? ' ' + inWords(n % 10000000) : '');
  };

  const integerPart = Math.floor(Math.abs(num));
  const decimalPart = Math.round((Math.abs(num) - integerPart) * 100);

  let str = 'Rupees ' + inWords(integerPart);
  if (decimalPart > 0) {
    str += ' and ' + inWords(decimalPart) + ' Paise';
  }
  str += ' only.';
  return str;
}

export function buildSampleGstInvoiceData(company?: any): GstInvoiceDocumentData {
  const companyName = company?.name || 'ZENTERPRIME TRADING CO.';
  const companyAddress =
    company?.address || '402, Commerce Square, Ring Road, Surat, Gujarat 395002';
  const companyPhone = company?.phone || '+91 98250 41200';
  const companyGstin = company?.gstin || '24AABCT1332L1ZT';
  const bankName = company?.bank_name || company?.raw_data?.bank_name || 'HDFC Bank Ltd.';
  const bankHolder =
    company?.account_holder || company?.account_name || company?.raw_data?.account_holder || companyName;
  const bankAccount =
    company?.account_number || company?.raw_data?.account_number || '50200048192044';
  const bankIfsc =
    company?.ifsc_code || company?.ifsc || company?.raw_data?.ifsc || 'HDFC0000248';

  const sampleItems: GstInvoiceLineItem[] = [
    {
      name: 'Industrial Steel Pipe 2-Inch (Grade 304)',
      hsn: '7306',
      qty: 40,
      rate: 850,
      amount: 34000,
      taxRate: 18,
      cgst: 3060,
      sgst: 3060,
      igst: 0,
      subtotal: 40120
    },
    {
      name: 'Precision Brass Coupling Valve 1.5"',
      hsn: '8481',
      qty: 25,
      rate: 620,
      amount: 15500,
      taxRate: 18,
      cgst: 1395,
      sgst: 1395,
      igst: 0,
      subtotal: 18290
    },
    {
      name: 'Heavy Duty Galvanized Flanges (Set of 10)',
      hsn: '7307',
      qty: 12,
      rate: 1250,
      amount: 15000,
      taxRate: 18,
      cgst: 1350,
      sgst: 1350,
      igst: 0,
      subtotal: 17700
    },
    {
      name: 'High-Pressure Sealant Gasket Kit',
      hsn: '8484',
      qty: 18,
      rate: 300,
      amount: 5400,
      taxRate: 12,
      cgst: 324,
      sgst: 324,
      igst: 0,
      subtotal: 6048
    }
  ];

  return {
    docTitle: 'Tax Invoice',
    companyName,
    companyAddress,
    companyPhone,
    companyGstin,
    hasGstin: true,
    customerName: 'SHREE VARDHMAN INFRASTRUCTURES PVT. LTD.',
    customerAddress: 'Plot 18, GIDC Industrial Estate, Phase II, Ahmedabad, Gujarat 382445',
    customerPhone: '+91 98791 33019',
    customerGstin: '24AADCS8921M1Z5',
    customerStateCountry: 'Gujarat, India',
    shipToName: 'SHREE VARDHMAN INFRASTRUCTURES PVT. LTD.',
    shipToAddress: 'Plot 18, GIDC Industrial Estate, Phase II, Ahmedabad, Gujarat 382445',
    invoiceNo: '2026-27/0148',
    invoiceDate: '13/12/26',
    poNumber: 'PO-SVI-8821',
    isInterState: false,
    items: sampleItems,
    totalQty: 95,
    totalAmount: 69900,
    totalCgst: 6129,
    totalSgst: 6129,
    totalIgst: 0,
    totalSubtotal: 82158,
    appliedCharges: [{ name: 'Freight & Handling', amount: 850, type: 'Charge' }],
    taxableVal: 69900,
    gstVal: 12258,
    grandTotalVal: 83008,
    bankName,
    bankHolder,
    bankAccount,
    bankIfsc
  };
}

interface GstInvoiceDocumentProps {
  data: GstInvoiceDocumentData;
  theme: InvoiceThemeConfig;
  innerRef?: React.Ref<HTMLDivElement>;
  className?: string;
}

const FONT_SIZE_MAP = {
  compact: { base: '11.2px', title: '19px', docTitle: '18.5px', table: '10.6px', th: '10px', total: '13px', rowPad: '5px 5px' },
  standard: { base: '12.2px', title: '21px', docTitle: '20.5px', table: '11.5px', th: '10.8px', total: '14px', rowPad: '7px 6px' },
  large: { base: '13.2px', title: '23px', docTitle: '22px', table: '12.3px', th: '11.4px', total: '15px', rowPad: '8px 6px' }
};

const RADIUS_MAP = {
  sharp: '0px',
  subtle: '4px',
  rounded: '8px'
};

export const GstInvoiceDocument: React.FC<GstInvoiceDocumentProps> = ({
  data,
  theme,
  innerRef,
  className = ''
}) => {
  const font = getFontById(theme.fontFamily);
  const sz = FONT_SIZE_MAP[theme.fontSize] || FONT_SIZE_MAP.standard;
  const radius = RADIUS_MAP[theme.cornerStyle] || '0px';
  const accent = theme.accentColor;
  const accentSoft = hexToRgba(accent, 0.08);
  const accentTint = hexToRgba(accent, 0.14);
  const accentBorder = hexToRgba(accent, 0.28);
  const accentStripe = hexToRgba(accent, 0.035);

  const tpl = theme.templateId;
  const isTally = tpl === 'tally-ledger';
  const isBanner = tpl === 'executive-banner';
  const isObsidian = tpl === 'bold-obsidian';
  const isMinimal = tpl === 'modern-minimal';
  const isStripe = tpl === 'corporate-stripe';
  const isCompact = tpl === 'compact-retail';
  const isEditorial = tpl === 'editorial-serif';
  const isSplit = tpl === 'split-sidebar';
  const isCleanGrid = tpl === 'clean-grid';

  const blankRowsTarget = isCompact ? 10 : isTally ? 9 : 7;
  const blankRowsNeeded = Math.max(0, blankRowsTarget - data.items.length);

  // Table header colors based on headerStyle
  const thStyle: React.CSSProperties =
    theme.headerStyle === 'solid'
      ? {
          backgroundColor: isObsidian ? '#0F172A' : accent,
          color: '#FFFFFF',
          borderBottom: isObsidian ? `2px solid ${accent}` : 'none'
        }
      : theme.headerStyle === 'tinted'
      ? {
          backgroundColor: accentTint,
          color: '#0F172A',
          borderTop: `1px solid ${accentBorder}`,
          borderBottom: `1.5px solid ${accent}`
        }
      : {
          backgroundColor: 'transparent',
          color: '#0F172A',
          borderTop: '1px solid #CBD5E1',
          borderBottom: `2px solid ${accent}`
        };

  const cellBorder =
    theme.tableStyle === 'bordered'
      ? '1px solid #CBD5E1'
      : 'none';
  const rowBottomBorder =
    theme.tableStyle === 'bordered'
      ? '1px solid #CBD5E1'
      : theme.tableStyle === 'minimal'
      ? '1px solid #E2E8F0'
      : '1px solid #EEF2F6';

  const cardBorderColor = isTally ? '#64748B' : isCleanGrid ? accentBorder : '#D5E0EB';
  const cardHeaderBg = isMinimal ? 'transparent' : isCleanGrid ? accentSoft : '#F4F8FA';

  const pageCssVars = {
    '--inv-font-family': font.cssFamily,
    '--inv-mono-family': font.monoFamily,
    '--inv-accent': accent,
    '--inv-accent-soft': accentSoft,
    '--inv-accent-tint': accentTint,
    '--inv-accent-border': accentBorder
  } as React.CSSProperties;

  // Render Header Variants by Template
  const renderHeader = () => {
    if (isBanner) {
      return (
        <div
          style={{
            backgroundColor: accent,
            color: '#FFFFFF',
            padding: '18px 20px',
            borderRadius: radius,
            marginBottom: '14px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '20px'
          }}
        >
          <div style={{ flex: '1 1 56%' }}>
            <div style={{ fontSize: sz.title, fontWeight: 800, letterSpacing: '0.3px', textTransform: 'uppercase', lineHeight: 1.15 }}>
              {data.companyName}
            </div>
            <div style={{ fontSize: '11px', opacity: 0.9, marginTop: '6px', lineHeight: 1.45 }}>
              {data.companyAddress || '—'}
            </div>
            <div style={{ fontSize: '11px', opacity: 0.92, marginTop: '4px', display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
              <span>GSTIN: <strong className="inv-mono">{data.companyGstin || 'URD'}</strong></span>
              {data.companyPhone && <span>Ph: {data.companyPhone}</span>}
            </div>
          </div>
          <div style={{ flex: '0 0 38%', textAlign: 'right' }}>
            <div style={{ fontSize: sz.docTitle, fontWeight: 800, letterSpacing: '0.4px', textTransform: 'uppercase', lineHeight: 1.1 }}>
              {data.docTitle}
            </div>
            <div style={{ marginTop: '8px', fontSize: '11.2px', lineHeight: 1.65 }}>
              <div>Invoice No: <strong className="inv-mono">{data.invoiceNo || '—'}</strong></div>
              <div>Date: <strong className="inv-mono">{data.invoiceDate || '—'}</strong></div>
              {data.poNumber && <div>PO No: <strong className="inv-mono">{data.poNumber}</strong></div>}
            </div>
          </div>
        </div>
      );
    }

    if (isObsidian) {
      return (
        <div
          style={{
            backgroundColor: '#0F172A',
            color: '#FFFFFF',
            padding: '18px 20px',
            borderRadius: radius,
            borderBottom: `4px solid ${accent}`,
            marginBottom: '14px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '20px'
          }}
        >
          <div style={{ flex: '1 1 56%' }}>
            <div style={{ fontSize: sz.title, fontWeight: 800, color: '#FFFFFF', textTransform: 'uppercase', letterSpacing: '0.4px', lineHeight: 1.15 }}>
              {data.companyName}
            </div>
            <div style={{ fontSize: '11px', color: '#CBD5E1', marginTop: '6px', lineHeight: 1.45 }}>
              {data.companyAddress || '—'}
            </div>
            <div style={{ fontSize: '11px', color: '#E2E8F0', marginTop: '5px', display: 'flex', gap: '16px' }}>
              <span>GSTIN: <strong className="inv-mono">{data.companyGstin || 'URD'}</strong></span>
              {data.companyPhone && <span>Phone: {data.companyPhone}</span>}
            </div>
          </div>
          <div style={{ flex: '0 0 38%', textAlign: 'right' }}>
            <div style={{ fontSize: sz.docTitle, fontWeight: 800, color: '#FFFFFF', textTransform: 'uppercase', letterSpacing: '0.5px', lineHeight: 1.1 }}>
              {data.docTitle}
            </div>
            <div style={{ marginTop: '8px', fontSize: '11.2px', color: '#CBD5E1', lineHeight: 1.65 }}>
              <div>Invoice #: <strong className="inv-mono" style={{ color: '#FFFFFF' }}>{data.invoiceNo || '—'}</strong></div>
              <div>Date: <strong className="inv-mono" style={{ color: '#FFFFFF' }}>{data.invoiceDate || '—'}</strong></div>
              <div>PO #: <strong className="inv-mono" style={{ color: '#FFFFFF' }}>{data.poNumber || '—'}</strong></div>
            </div>
          </div>
        </div>
      );
    }

    if (isEditorial) {
      return (
        <div style={{ marginBottom: '14px', textAlign: 'center' }}>
          <div style={{ fontSize: sz.title, fontWeight: 700, color: accent, letterSpacing: '1px', textTransform: 'uppercase', lineHeight: 1.2 }}>
            {data.companyName}
          </div>
          <div style={{ fontSize: '11.2px', color: '#475569', marginTop: '4px' }}>
            {data.companyAddress || '—'}
          </div>
          <div style={{ fontSize: '11px', color: '#334155', marginTop: '3px' }}>
            GSTIN: <strong className="inv-mono">{data.companyGstin || 'URD'}</strong>
            {data.companyPhone ? `  ·  Phone: ${data.companyPhone}` : ''}
          </div>
          <div
            style={{
              marginTop: '10px',
              padding: '6px 0',
              borderTop: `2px solid ${accent}`,
              borderBottom: `1px solid ${accentBorder}`,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: '11.5px'
            }}
          >
            <span style={{ color: '#475569' }}>
              Invoice No: <strong className="inv-mono" style={{ color: '#0F172A' }}>{data.invoiceNo || '—'}</strong>
            </span>
            <span style={{ fontSize: '14.5px', fontWeight: 700, color: '#0F172A', textTransform: 'uppercase', letterSpacing: '1.2px' }}>
              {data.docTitle}
            </span>
            <span style={{ color: '#475569' }}>
              Date: <strong className="inv-mono" style={{ color: '#0F172A' }}>{data.invoiceDate || '—'}</strong>
              {data.poNumber ? `  ·  PO: ${data.poNumber}` : ''}
            </span>
          </div>
        </div>
      );
    }

    if (isTally) {
      return (
        <div style={{ borderBottom: `1.5px solid ${cardBorderColor}`, marginBottom: '0px' }}>
          <div
            style={{
              backgroundColor: accentSoft,
              borderBottom: `1px solid ${cardBorderColor}`,
              padding: '6px 12px',
              textAlign: 'center',
              fontSize: '13.5px',
              fontWeight: 800,
              color: accent,
              textTransform: 'uppercase',
              letterSpacing: '1px'
            }}
          >
            {data.docTitle}
          </div>
          <div style={{ display: 'table', width: '100%' }}>
            <div style={{ display: 'table-cell', width: '56%', padding: '10px 12px', verticalAlign: 'top', borderRight: `1px solid ${cardBorderColor}` }}>
              <div style={{ fontSize: '16px', fontWeight: 800, color: '#0F172A', textTransform: 'uppercase' }}>
                {data.companyName}
              </div>
              <div style={{ fontSize: '11px', color: '#334155', marginTop: '4px', lineHeight: 1.4 }}>
                {data.companyAddress || '—'}
              </div>
              <div style={{ fontSize: '11px', color: '#0F172A', marginTop: '4px' }}>
                GSTIN/UIN: <strong className="inv-mono">{data.companyGstin || 'URD'}</strong>
                {data.companyPhone ? `  |  Ph: ${data.companyPhone}` : ''}
              </div>
            </div>
            <div style={{ display: 'table-cell', width: '44%', verticalAlign: 'top' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }}>
                <tbody>
                  <tr>
                    <td style={{ padding: '5px 8px', borderBottom: `1px solid ${cardBorderColor}`, borderRight: `1px solid ${cardBorderColor}`, color: '#475569', width: '46%' }}>Invoice No.</td>
                    <td className="inv-mono" style={{ padding: '5px 8px', borderBottom: `1px solid ${cardBorderColor}`, fontWeight: 700, color: '#0F172A' }}>{data.invoiceNo || '—'}</td>
                  </tr>
                  <tr>
                    <td style={{ padding: '5px 8px', borderBottom: `1px solid ${cardBorderColor}`, borderRight: `1px solid ${cardBorderColor}`, color: '#475569' }}>Dated</td>
                    <td className="inv-mono" style={{ padding: '5px 8px', borderBottom: `1px solid ${cardBorderColor}`, fontWeight: 700, color: '#0F172A' }}>{data.invoiceDate || '—'}</td>
                  </tr>
                  <tr>
                    <td style={{ padding: '5px 8px', borderRight: `1px solid ${cardBorderColor}`, color: '#475569' }}>Buyer&apos;s Order No.</td>
                    <td className="inv-mono" style={{ padding: '5px 8px', fontWeight: 600, color: '#0F172A' }}>{data.poNumber || '—'}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      );
    }

    if (isCompact) {
      return (
        <div style={{ marginBottom: '10px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', paddingBottom: '8px', borderBottom: `2px solid ${accent}` }}>
            <div>
              <span style={{ fontSize: '18px', fontWeight: 800, color: accent, textTransform: 'uppercase' }}>{data.companyName}</span>
              <span style={{ fontSize: '10.8px', color: '#475569', marginLeft: '10px' }}>GSTIN: <strong className="inv-mono" style={{ color: '#0F172A' }}>{data.companyGstin || 'URD'}</strong></span>
            </div>
            <div style={{ fontSize: '16px', fontWeight: 800, color: '#0F172A', textTransform: 'uppercase' }}>{data.docTitle}</div>
          </div>
          <div style={{ fontSize: '10.8px', color: '#475569', padding: '5px 0', display: 'flex', justifyContent: 'space-between', gap: '12px' }}>
            <span>{data.companyAddress || '—'}</span>
            {data.companyPhone && <span style={{ whiteSpace: 'nowrap' }}>Ph: {data.companyPhone}</span>}
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, 1fr)',
              backgroundColor: accentSoft,
              border: `1px solid ${accentBorder}`,
              borderRadius: radius,
              fontSize: '10.8px'
            }}
          >
            <div style={{ padding: '5px 8px', borderRight: `1px solid ${accentBorder}` }}>
              <span style={{ color: '#64748B', display: 'block', fontSize: '9.8px' }}>Invoice No</span>
              <strong className="inv-mono" style={{ color: '#0F172A' }}>{data.invoiceNo || '—'}</strong>
            </div>
            <div style={{ padding: '5px 8px', borderRight: `1px solid ${accentBorder}` }}>
              <span style={{ color: '#64748B', display: 'block', fontSize: '9.8px' }}>Invoice Date</span>
              <strong className="inv-mono" style={{ color: '#0F172A' }}>{data.invoiceDate || '—'}</strong>
            </div>
            <div style={{ padding: '5px 8px', borderRight: `1px solid ${accentBorder}` }}>
              <span style={{ color: '#64748B', display: 'block', fontSize: '9.8px' }}>PO Reference</span>
              <strong className="inv-mono" style={{ color: '#0F172A' }}>{data.poNumber || '—'}</strong>
            </div>
            <div style={{ padding: '5px 8px' }}>
              <span style={{ color: '#64748B', display: 'block', fontSize: '9.8px' }}>Tax Regime</span>
              <strong style={{ color: '#0F172A' }}>{data.hasGstin ? (data.isInterState ? 'IGST' : 'CGST + SGST') : 'Non-GST'}</strong>
            </div>
          </div>
        </div>
      );
    }

    if (isSplit) {
      return (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'stretch', gap: '14px', marginBottom: '14px' }}>
          <div style={{ flex: '1 1 58%', paddingTop: '2px' }}>
            <div style={{ fontSize: sz.title, fontWeight: 800, color: accent, textTransform: 'uppercase', letterSpacing: '0.2px', lineHeight: 1.15 }}>
              {data.companyName}
            </div>
            <div style={{ fontSize: '11.5px', color: '#475569', marginTop: '6px', lineHeight: 1.45 }}>
              {data.companyAddress || '—'}
            </div>
            <div style={{ fontSize: '11.5px', color: '#334155', marginTop: '6px', display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
              <span>GSTIN: <strong className="inv-mono" style={{ color: '#0F172A' }}>{data.companyGstin || 'URD'}</strong></span>
              {data.companyPhone && <span>Phone: <strong style={{ color: '#0F172A' }}>{data.companyPhone}</strong></span>}
            </div>
          </div>
          <div
            style={{
              flex: '0 0 38%',
              backgroundColor: accentSoft,
              border: `1px solid ${accentBorder}`,
              borderRadius: radius,
              padding: '12px 14px'
            }}
          >
            <div style={{ fontSize: '16px', fontWeight: 800, color: accent, textTransform: 'uppercase', marginBottom: '8px' }}>
              {data.docTitle}
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11.2px' }}>
              <tbody>
                <tr>
                  <td style={{ padding: '2px 0', color: '#64748B' }}>Invoice No</td>
                  <td className="inv-mono" style={{ padding: '2px 0', textAlign: 'right', fontWeight: 700, color: '#0F172A' }}>{data.invoiceNo || '—'}</td>
                </tr>
                <tr>
                  <td style={{ padding: '2px 0', color: '#64748B' }}>Date</td>
                  <td className="inv-mono" style={{ padding: '2px 0', textAlign: 'right', fontWeight: 700, color: '#0F172A' }}>{data.invoiceDate || '—'}</td>
                </tr>
                <tr>
                  <td style={{ padding: '2px 0', color: '#64748B' }}>PO Number</td>
                  <td className="inv-mono" style={{ padding: '2px 0', textAlign: 'right', fontWeight: 600, color: '#0F172A' }}>{data.poNumber || '—'}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      );
    }

    if (isMinimal) {
      return (
        <div style={{ borderTop: `4px solid ${accent}`, paddingTop: '14px', paddingBottom: '14px', borderBottom: '1px solid #E2E8F0', marginBottom: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '20px' }}>
          <div style={{ flex: '1 1 56%' }}>
            <div style={{ fontSize: sz.title, fontWeight: 700, color: '#0F172A', letterSpacing: '-0.3px', lineHeight: 1.15 }}>
              {data.companyName}
            </div>
            <div style={{ fontSize: '11.5px', color: '#64748B', marginTop: '5px', lineHeight: 1.45 }}>
              {data.companyAddress || '—'}
            </div>
            <div style={{ fontSize: '11.2px', color: '#475569', marginTop: '5px' }}>
              GSTIN <strong className="inv-mono" style={{ color: '#0F172A' }}>{data.companyGstin || 'URD'}</strong>
              {data.companyPhone ? `  ·  ${data.companyPhone}` : ''}
            </div>
          </div>
          <div style={{ flex: '0 0 38%', textAlign: 'right' }}>
            <div style={{ fontSize: sz.docTitle, fontWeight: 700, color: accent, letterSpacing: '-0.3px', lineHeight: 1.1 }}>
              {data.docTitle}
            </div>
            <div style={{ marginTop: '8px', fontSize: '11.5px', color: '#475569', lineHeight: 1.6 }}>
              <div>No. <strong className="inv-mono" style={{ color: '#0F172A' }}>{data.invoiceNo || '—'}</strong></div>
              <div>Date <strong className="inv-mono" style={{ color: '#0F172A' }}>{data.invoiceDate || '—'}</strong></div>
              {data.poNumber && <div>PO <strong className="inv-mono" style={{ color: '#0F172A' }}>{data.poNumber}</strong></div>}
            </div>
          </div>
        </div>
      );
    }

    // Default / Classic Crimson / Corporate Stripe / Clean Grid split header
    return (
      <div
        style={{
          display: 'table',
          width: '100%',
          border: isCleanGrid ? `1px solid ${cardBorderColor}` : 'none',
          borderBottom: isCleanGrid ? `1px solid ${cardBorderColor}` : '1px solid #E2E8F0',
          borderRadius: isCleanGrid ? radius : '0px',
          padding: isCleanGrid ? '12px' : '0 0 14px 0',
          marginBottom: '14px',
          backgroundColor: isCleanGrid ? '#FFFFFF' : 'transparent'
        }}
      >
        <div style={{ display: 'table-cell', width: '50%', verticalAlign: 'top', paddingRight: '16px' }}>
          <div style={{ fontSize: sz.title, fontWeight: 800, color: accent, textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: '8px', lineHeight: 1.15 }}>
            {data.companyName}
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <tbody>
              <tr>
                <td style={{ padding: '2.5px 0', fontSize: '11.5px', color: '#64748B', width: '32%' }}>Phone</td>
                <td style={{ padding: '2.5px 0', fontSize: '11.5px', color: '#0F172A', fontWeight: 500, textAlign: 'right' }}>{data.companyPhone || '—'}</td>
              </tr>
              <tr>
                <td style={{ padding: '2.5px 0', fontSize: '11.5px', color: '#64748B' }}>GSTIN</td>
                <td className="inv-mono" style={{ padding: '2.5px 0', fontSize: '11.5px', color: '#0F172A', fontWeight: 700, textAlign: 'right' }}>{data.companyGstin || 'URD'}</td>
              </tr>
              <tr>
                <td style={{ padding: '2.5px 0', fontSize: '11.5px', color: '#64748B', verticalAlign: 'top' }}>Address</td>
                <td style={{ padding: '2.5px 0', fontSize: '11.5px', color: '#0F172A', fontWeight: 500, textAlign: 'right' }}>{data.companyAddress || '—'}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div style={{ display: 'table-cell', width: '50%', verticalAlign: 'top', paddingLeft: '18px', borderLeft: '1px solid #E2E8F0' }}>
          <div style={{ fontSize: sz.docTitle, fontWeight: 800, color: '#0F172A', letterSpacing: '-0.2px', marginBottom: '8px', lineHeight: 1.15 }}>
            {data.docTitle}
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <tbody>
              <tr>
                <td style={{ padding: '2.5px 0', fontSize: '11.5px', color: '#64748B', width: '48%' }}>Invoice Number</td>
                <td className="inv-mono" style={{ padding: '2.5px 0', fontSize: '11.5px', color: '#0F172A', fontWeight: 700, textAlign: 'right' }}>{data.invoiceNo || '—'}</td>
              </tr>
              <tr>
                <td style={{ padding: '2.5px 0', fontSize: '11.5px', color: '#64748B' }}>Invoice Date</td>
                <td className="inv-mono" style={{ padding: '2.5px 0', fontSize: '11.5px', color: '#0F172A', fontWeight: 700, textAlign: 'right' }}>{data.invoiceDate || '—'}</td>
              </tr>
              <tr>
                <td style={{ padding: '2.5px 0', fontSize: '11.5px', color: '#64748B' }}>Purchase Order Number</td>
                <td className="inv-mono" style={{ padding: '2.5px 0', fontSize: '11.5px', color: '#0F172A', fontWeight: 700, textAlign: 'right' }}>{data.poNumber || '—'}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  // Render Billed To / Shipped To Section
  const renderPartySection = () => {
    if (isMinimal) {
      return (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px', marginBottom: '16px', paddingBottom: '12px', borderBottom: '1px solid #E2E8F0' }}>
          <div>
            <div style={{ fontSize: '10.5px', fontWeight: 600, color: accent, textTransform: 'uppercase', letterSpacing: '0.6px', marginBottom: '4px' }}>Billed To</div>
            <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#0F172A', textTransform: 'uppercase' }}>{data.customerName}</div>
            <div style={{ fontSize: '11.2px', color: '#475569', marginTop: '4px', lineHeight: 1.45 }}>
              <div>GSTIN: <strong className="inv-mono" style={{ color: '#0F172A' }}>{data.customerGstin || '—'}</strong></div>
              <div>Phone: {data.customerPhone || '—'}</div>
            </div>
          </div>
          <div>
            <div style={{ fontSize: '10.5px', fontWeight: 600, color: accent, textTransform: 'uppercase', letterSpacing: '0.6px', marginBottom: '4px' }}>Shipped To</div>
            <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#0F172A', textTransform: 'uppercase' }}>{data.shipToName}</div>
            <div style={{ fontSize: '11.2px', color: '#475569', marginTop: '4px', lineHeight: 1.45 }}>
              <div>{data.shipToAddress || '—'}</div>
              <div>Place of Supply: <strong style={{ color: '#0F172A' }}>{data.customerStateCountry}</strong></div>
            </div>
          </div>
        </div>
      );
    }

    if (isSplit) {
      return (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '14px' }}>
          <div style={{ border: `1px solid ${cardBorderColor}`, borderRadius: radius, padding: '10px 12px', backgroundColor: '#FFFFFF' }}>
            <div style={{ fontSize: '10.5px', fontWeight: 700, color: accent, textTransform: 'uppercase', letterSpacing: '0.4px' }}>Billed To</div>
            <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#0F172A', marginTop: '3px', textTransform: 'uppercase' }}>{data.customerName}</div>
            <div style={{ fontSize: '11.2px', color: '#475569', marginTop: '5px', lineHeight: 1.5 }}>
              <div>GSTIN: <strong className="inv-mono" style={{ color: '#0F172A' }}>{data.customerGstin || '—'}</strong></div>
              <div>Phone: {data.customerPhone || '—'}</div>
            </div>
          </div>
          <div style={{ border: `1px solid ${cardBorderColor}`, borderRadius: radius, padding: '10px 12px', backgroundColor: '#FFFFFF' }}>
            <div style={{ fontSize: '10.5px', fontWeight: 700, color: accent, textTransform: 'uppercase', letterSpacing: '0.4px' }}>Shipped To</div>
            <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#0F172A', marginTop: '3px', textTransform: 'uppercase' }}>{data.shipToName}</div>
            <div style={{ fontSize: '11.2px', color: '#475569', marginTop: '5px', lineHeight: 1.5 }}>
              <div>{data.shipToAddress || '—'}</div>
              <div>State: <strong style={{ color: '#0F172A' }}>{data.customerStateCountry}</strong></div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        style={{
          border: isTally ? 'none' : `1px solid ${cardBorderColor}`,
          borderBottom: isTally ? `1.5px solid ${cardBorderColor}` : `1px solid ${cardBorderColor}`,
          borderRadius: isTally ? '0px' : radius,
          overflow: 'hidden',
          marginBottom: isTally ? '0px' : isCompact ? '10px' : '14px',
          backgroundColor: '#FFFFFF'
        }}
      >
        <div style={{ display: 'table', width: '100%', backgroundColor: cardHeaderBg, borderBottom: `1px solid ${cardBorderColor}` }}>
          <div style={{ display: 'table-cell', width: '50%', padding: isCompact ? '5px 10px' : '7px 12px', borderRight: `1px solid ${cardBorderColor}` }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <span style={{ color: '#64748B', fontSize: '11px' }}>Billed to</span>
              <span style={{ fontWeight: 700, color: '#0F172A', textTransform: 'uppercase', fontSize: '11.8px', textAlign: 'right' }}>{data.customerName}</span>
            </div>
          </div>
          <div style={{ display: 'table-cell', width: '50%', padding: isCompact ? '5px 10px' : '7px 12px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <span style={{ color: '#64748B', fontSize: '11px' }}>Shipped to</span>
              <span style={{ fontWeight: 700, color: '#0F172A', textTransform: 'uppercase', fontSize: '11.8px', textAlign: 'right' }}>{data.shipToName}</span>
            </div>
          </div>
        </div>
        <div style={{ display: 'table', width: '100%' }}>
          <div style={{ display: 'table-cell', width: '50%', padding: isCompact ? '7px 10px' : '9px 12px', verticalAlign: 'top', borderRight: `1px solid ${cardBorderColor}` }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                <tr>
                  <td style={{ padding: '2px 0', fontSize: '11.2px', color: '#64748B', width: '36%' }}>GSTIN</td>
                  <td className="inv-mono" style={{ padding: '2px 0', fontSize: '11.2px', color: '#0F172A', fontWeight: 700, textAlign: 'right' }}>{data.customerGstin || '—'}</td>
                </tr>
                <tr>
                  <td style={{ padding: '2px 0', fontSize: '11.2px', color: '#64748B' }}>Phone</td>
                  <td style={{ padding: '2px 0', fontSize: '11.2px', color: '#0F172A', fontWeight: 500, textAlign: 'right' }}>{data.customerPhone || '—'}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div style={{ display: 'table-cell', width: '50%', padding: isCompact ? '7px 10px' : '9px 12px', verticalAlign: 'top' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                <tr>
                  <td style={{ padding: '2px 0', fontSize: '11.2px', color: '#64748B', width: '36%', verticalAlign: 'top' }}>Address</td>
                  <td style={{ padding: '2px 0', fontSize: '11.2px', color: '#0F172A', fontWeight: 500, textAlign: 'right' }}>{data.shipToAddress || '—'}</td>
                </tr>
                <tr>
                  <td style={{ padding: '2px 0', fontSize: '11.2px', color: '#64748B' }}>State &amp; Country</td>
                  <td style={{ padding: '2px 0', fontSize: '11.2px', color: '#0F172A', fontWeight: 700, textAlign: 'right' }}>{data.customerStateCountry}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  };

  const grandTotalStyle: React.CSSProperties =
    isObsidian
      ? {
          backgroundColor: '#0F172A',
          color: '#FFFFFF',
          border: `1px solid #0F172A`,
          borderRadius: radius
        }
      : isSplit || isBanner
      ? {
          backgroundColor: accent,
          color: '#FFFFFF',
          border: `1px solid ${accent}`,
          borderRadius: radius
        }
      : isMinimal
      ? {
          backgroundColor: 'transparent',
          color: '#0F172A',
          borderTop: `2px solid ${accent}`,
          borderBottom: `2px solid ${accent}`,
          borderRadius: '0px'
        }
      : {
          backgroundColor: accentSoft,
          color: '#0F172A',
          border: `1px solid ${accentBorder}`,
          borderRadius: radius
        };

  return (
    <div
      ref={innerRef}
      style={{
        ...pageCssVars,
        width: '210mm',
        minHeight: '297mm',
        height: '297mm',
        padding: isStripe ? '10mm 10mm 10mm 14mm' : '10mm',
        backgroundColor: '#FFFFFF',
        boxSizing: 'border-box',
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        fontSize: sz.base,
        lineHeight: 1.4,
        color: '#1E293B',
        overflow: 'hidden'
      }}
      className={`zp-invoice-sheet exact-a4-page ${className}`}
    >
      {/* Corporate Stripe Left Accent Rail */}
      {isStripe && (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            width: '5.5mm',
            backgroundColor: accent
          }}
        />
      )}

      {/* Inner Frame wrapper (Tally Ledger gets a crisp accounting outer border) */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          flex: 1,
          border: isTally ? `1.5px solid ${cardBorderColor}` : 'none',
          boxSizing: 'border-box'
        }}
      >
        <div>
          {renderHeader()}
          {renderPartySection()}

          {/* Line Items GST Table */}
          <div
            style={{
              width: '100%',
              marginBottom: isTally ? '0px' : '12px',
              borderRadius: isTally ? '0px' : radius,
              overflow: 'hidden',
              border: theme.tableStyle === 'bordered' && !isTally ? '1px solid #CBD5E1' : 'none'
            }}
          >
            <table style={{ width: '100%', tableLayout: 'fixed', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  {[
                    { key: 'sr', label: 'Sr', w: '5%', align: 'center' as const },
                    { key: 'desc', label: 'Particulars', w: '27%', align: 'left' as const },
                    { key: 'hsn', label: 'HSN', w: '9%', align: 'center' as const },
                    { key: 'qty', label: 'QTY', w: '7%', align: 'center' as const },
                    { key: 'rate', label: 'Rate', w: '9%', align: 'right' as const },
                    { key: 'amt', label: 'Amount', w: '11%', align: 'right' as const },
                    { key: 'tax', label: data.hasGstin ? 'Tax %' : '—', w: '7%', align: 'center' as const },
                    { key: 'cgst', label: data.hasGstin ? (data.isInterState ? 'IGST' : 'CGST') : '—', w: '8%', align: 'right' as const },
                    { key: 'sgst', label: data.hasGstin ? (data.isInterState ? '—' : 'SGST') : '—', w: '8%', align: 'right' as const },
                    { key: 'sub', label: 'Subtotal', w: '9%', align: 'right' as const }
                  ].map((col) => (
                    <th
                      key={col.key}
                      style={{
                        ...thStyle,
                        width: col.w,
                        textAlign: col.align,
                        fontWeight: 600,
                        fontSize: sz.th,
                        textTransform: 'uppercase',
                        letterSpacing: '0.25px',
                        padding: isCompact ? '6px 5px' : '8px 5px',
                        borderRight:
                          theme.tableStyle === 'bordered' && col.key !== 'sub'
                            ? theme.headerStyle === 'solid'
                              ? '1px solid rgba(255,255,255,0.22)'
                              : '1px solid #CBD5E1'
                            : 'none'
                      }}
                    >
                      {col.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.items.map((item, idx) => {
                  const rowBg =
                    theme.tableStyle === 'striped' && idx % 2 === 1 ? accentStripe : '#FFFFFF';
                  return (
                    <tr key={`item-${idx}`} style={{ backgroundColor: rowBg }}>
                      <td style={{ padding: sz.rowPad, fontSize: sz.table, textAlign: 'center', borderBottom: rowBottomBorder, borderRight: cellBorder }}>{idx + 1}</td>
                      <td style={{ padding: sz.rowPad, fontSize: sz.table, textAlign: 'left', fontWeight: 600, color: '#0F172A', borderBottom: rowBottomBorder, borderRight: cellBorder, wordBreak: 'break-word' }}>{item.name}</td>
                      <td className="inv-mono" style={{ padding: sz.rowPad, fontSize: sz.table, textAlign: 'center', borderBottom: rowBottomBorder, borderRight: cellBorder }}>{item.hsn || '—'}</td>
                      <td className="inv-mono" style={{ padding: sz.rowPad, fontSize: sz.table, textAlign: 'center', borderBottom: rowBottomBorder, borderRight: cellBorder }}>{item.qty}</td>
                      <td className="inv-mono" style={{ padding: sz.rowPad, fontSize: sz.table, textAlign: 'right', borderBottom: rowBottomBorder, borderRight: cellBorder }}>{item.rate.toFixed(2)}</td>
                      <td className="inv-mono" style={{ padding: sz.rowPad, fontSize: sz.table, textAlign: 'right', borderBottom: rowBottomBorder, borderRight: cellBorder }}>{item.amount.toFixed(2)}</td>
                      <td className="inv-mono" style={{ padding: sz.rowPad, fontSize: sz.table, textAlign: 'center', borderBottom: rowBottomBorder, borderRight: cellBorder }}>{data.hasGstin ? `${item.taxRate}%` : '—'}</td>
                      <td className="inv-mono" style={{ padding: sz.rowPad, fontSize: sz.table, textAlign: 'right', borderBottom: rowBottomBorder, borderRight: cellBorder }}>
                        {data.hasGstin ? (data.isInterState ? item.igst.toFixed(2) : item.cgst.toFixed(2)) : '—'}
                      </td>
                      <td className="inv-mono" style={{ padding: sz.rowPad, fontSize: sz.table, textAlign: 'right', borderBottom: rowBottomBorder, borderRight: cellBorder }}>
                        {data.hasGstin ? (data.isInterState ? '—' : item.sgst.toFixed(2)) : '—'}
                      </td>
                      <td className="inv-mono" style={{ padding: sz.rowPad, fontSize: sz.table, textAlign: 'right', fontWeight: 700, color: '#0F172A', borderBottom: rowBottomBorder }}>
                        {item.subtotal.toFixed(2)}
                      </td>
                    </tr>
                  );
                })}
                {Array.from({ length: blankRowsNeeded }).map((_, idx) => (
                  <tr key={`blank-${idx}`}>
                    <td colSpan={10} style={{ height: isCompact ? '20px' : '23px', borderBottom: theme.tableStyle === 'bordered' ? '1px solid #E2E8F0' : '1px solid #F8FAFC' }}>
                      &nbsp;
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr style={{ backgroundColor: isMinimal ? '#F8FAFC' : accentSoft, borderTop: `1.5px solid ${accentBorder}`, borderBottom: `1px solid ${accentBorder}` }}>
                  <td style={{ padding: '7px 5px', fontSize: sz.table, fontWeight: 700 }}></td>
                  <td style={{ padding: '7px 5px', fontSize: sz.table, fontWeight: 700, color: '#0F172A' }}>Total</td>
                  <td style={{ padding: '7px 5px' }}></td>
                  <td className="inv-mono" style={{ padding: '7px 5px', fontSize: sz.table, fontWeight: 700, textAlign: 'center', color: '#0F172A' }}>{data.totalQty}</td>
                  <td style={{ padding: '7px 5px' }}></td>
                  <td className="inv-mono" style={{ padding: '7px 5px', fontSize: sz.table, fontWeight: 700, textAlign: 'right', color: '#0F172A' }}>{data.totalAmount.toFixed(2)}</td>
                  <td style={{ padding: '7px 5px' }}></td>
                  <td className="inv-mono" style={{ padding: '7px 5px', fontSize: sz.table, fontWeight: 700, textAlign: 'right', color: '#0F172A' }}>
                    {data.hasGstin ? (data.isInterState ? data.totalIgst.toFixed(2) : data.totalCgst.toFixed(2)) : ''}
                  </td>
                  <td className="inv-mono" style={{ padding: '7px 5px', fontSize: sz.table, fontWeight: 700, textAlign: 'right', color: '#0F172A' }}>
                    {data.hasGstin ? (data.isInterState ? '—' : data.totalSgst.toFixed(2)) : ''}
                  </td>
                  <td className="inv-mono" style={{ padding: '7px 5px', fontSize: sz.table, fontWeight: 700, textAlign: 'right', color: '#0F172A' }}>{data.totalSubtotal.toFixed(2)}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Calculation & Amount in Words */}
          <div
            style={{
              display: 'table',
              width: '100%',
              padding: isTally ? '10px 12px' : '0',
              borderBottom: isTally ? `1px solid ${cardBorderColor}` : 'none',
              marginBottom: isTally ? '0px' : '12px'
            }}
          >
            <div style={{ display: 'table-cell', width: '50%', verticalAlign: 'top', paddingRight: '18px' }}>
              {theme.showAmountInWords && (
                <div>
                  <div style={{ fontSize: '11px', fontStyle: 'italic', color: '#64748B', marginBottom: '4px' }}>
                    Grand Total in words
                  </div>
                  <div style={{ borderBottom: `1px solid ${isCleanGrid ? accentBorder : '#CBD5E1'}`, marginBottom: '6px' }} />
                  <div style={{ fontSize: '11.8px', fontWeight: 700, color: '#0F172A', lineHeight: 1.45 }}>
                    {numberToWords(data.grandTotalVal)}
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: 'table-cell', width: '50%', verticalAlign: 'top', paddingLeft: '18px' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <tbody>
                  <tr>
                    <td style={{ padding: '3px 0', fontSize: '11.5px', color: '#475569', fontWeight: 500 }}>Taxable Amount</td>
                    <td className="inv-mono" style={{ padding: '3px 0', fontSize: '11.5px', textAlign: 'right', fontWeight: 600, color: '#0F172A' }}>
                      {data.taxableVal.toFixed(2)}
                    </td>
                  </tr>
                  {data.hasGstin && (
                    <tr>
                      <td style={{ padding: '3px 0', fontSize: '11.5px', color: '#475569', fontWeight: 500 }}>GST Amount</td>
                      <td className="inv-mono" style={{ padding: '3px 0', fontSize: '11.5px', textAlign: 'right', fontWeight: 600, color: '#0F172A' }}>
                        {data.gstVal.toFixed(2)}
                      </td>
                    </tr>
                  )}
                  {data.appliedCharges.map((ch, idx) => (
                    <tr key={idx}>
                      <td style={{ padding: '3px 0', fontSize: '11.5px', color: '#475569', fontWeight: 500 }}>{ch.name}</td>
                      <td className="inv-mono" style={{ padding: '3px 0', fontSize: '11.5px', textAlign: 'right', fontWeight: 600, color: '#0F172A' }}>
                        {ch.type === 'Deduction' ? `-${Math.abs(ch.amount).toFixed(2)}` : Number(ch.amount || 0).toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div
                style={{
                  ...grandTotalStyle,
                  padding: '8px 12px',
                  marginTop: '8px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontWeight: 700,
                  fontSize: '13px'
                }}
              >
                <span>Grand Total</span>
                <span className="inv-mono" style={{ fontSize: sz.total, fontWeight: 800 }}>
                  ₹ {data.grandTotalVal.toFixed(2)}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Footer: Bank Details + Signatory + Optional Terms */}
        <div
          style={{
            marginTop: 'auto',
            borderTop: isTally ? 'none' : '1px solid #E2E8F0',
            padding: isTally ? '10px 12px' : '12px 0 0 0'
          }}
        >
          {(theme.showBankDetails || theme.showSignatureBox) && (
            <div style={{ display: 'table', width: '100%' }}>
              <div style={{ display: 'table-cell', width: '50%', verticalAlign: 'top', paddingRight: '18px' }}>
                {theme.showBankDetails && (
                  <div>
                    <div style={{ fontSize: '11px', fontStyle: 'italic', color: '#64748B', marginBottom: '4px' }}>
                      Bank Details
                    </div>
                    <div style={{ borderBottom: `1px solid ${isCleanGrid ? accentBorder : '#CBD5E1'}`, marginBottom: '6px' }} />
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <tbody>
                        <tr>
                          <td style={{ padding: '2px 0', fontSize: '11.2px', color: '#64748B', width: '36%' }}>Bank</td>
                          <td style={{ padding: '2px 0', fontSize: '11.2px', color: '#0F172A', fontWeight: 500, textAlign: 'right' }}>{data.bankName || '—'}</td>
                        </tr>
                        <tr>
                          <td style={{ padding: '2px 0', fontSize: '11.2px', color: '#64748B' }}>A/c Holder</td>
                          <td style={{ padding: '2px 0', fontSize: '11.2px', color: '#0F172A', fontWeight: 500, textAlign: 'right' }}>{data.bankHolder || data.companyName || '—'}</td>
                        </tr>
                        <tr>
                          <td style={{ padding: '2px 0', fontSize: '11.2px', color: '#64748B' }}>A/c Number</td>
                          <td className="inv-mono" style={{ padding: '2px 0', fontSize: '11.2px', color: '#0F172A', fontWeight: 700, textAlign: 'right' }}>{data.bankAccount || '—'}</td>
                        </tr>
                        <tr>
                          <td style={{ padding: '2px 0', fontSize: '11.2px', color: '#64748B' }}>IFSC Code</td>
                          <td className="inv-mono" style={{ padding: '2px 0', fontSize: '11.2px', color: '#0F172A', fontWeight: 700, textAlign: 'right' }}>{data.bankIfsc || '—'}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div style={{ display: 'table-cell', width: '50%', verticalAlign: 'bottom', textAlign: 'right', paddingLeft: '18px' }}>
                {theme.showSignatureBox && (
                  <div style={{ display: 'inline-block', textAlign: 'center', width: '200px' }}>
                    <div style={{ fontSize: '11px', fontStyle: 'italic', color: '#64748B', marginBottom: '36px', textAlign: 'right' }}>
                      for {data.companyName}
                    </div>
                    <div style={{ borderBottom: '1px solid #CBD5E1', marginBottom: '4px' }} />
                    <div style={{ fontSize: '11px', fontStyle: 'italic', color: '#64748B' }}>
                      Authorized Signatory
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {theme.showTermsFooter && theme.footerNote.trim() && (
            <div
              style={{
                marginTop: '10px',
                paddingTop: '8px',
                borderTop: '1px dashed #CBD5E1',
                fontSize: '10.5px',
                color: '#64748B',
                lineHeight: 1.4
              }}
            >
              <strong style={{ color: '#334155' }}>Declaration: </strong>
              {theme.footerNote}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
