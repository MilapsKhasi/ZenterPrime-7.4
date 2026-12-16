import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  LayoutTemplate,
  Palette,
  RotateCcw,
  SlidersHorizontal,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { getActiveCompanyId } from '../utils/helpers';
import {
  DEFAULT_INVOICE_THEME,
  INVOICE_COLOR_SWATCHES,
  INVOICE_FONT_OPTIONS,
  INVOICE_TEMPLATES,
  type InvoiceCornerStyle,
  type InvoiceFontSize,
  type InvoiceHeaderStyle,
  type InvoiceTableStyle,
  type InvoiceTemplateDefinition,
  type InvoiceTemplateId,
  type InvoiceThemeConfig,
  buildPresetForTemplate,
  getTemplateById,
  hexToRgba,
  loadInvoiceTheme,
  normalizeHexColor,
  saveInvoiceTheme
} from '../utils/invoiceTheme';
import {
  GstInvoiceDocument,
  type GstInvoiceDocumentData,
  buildSampleGstInvoiceData
} from './GstInvoiceDocument';

interface InvoiceThemeCustomizerModalProps {
  isOpen: boolean;
  onClose: () => void;
  previewData?: GstInvoiceDocumentData | null;
  onSaved?: (theme: InvoiceThemeConfig) => void;
}

type InspectorTab = 'templates' | 'style' | 'layout';
type ZoomMode = 'fit' | '75' | '100';

// A4 dimensions in CSS px at 96dpi (210mm x 297mm)
const A4_WIDTH_PX = 793.7;
const A4_HEIGHT_PX = 1122.5;

const TemplateThumbnail: React.FC<{ tpl: InvoiceTemplateDefinition; accent: string }> = ({
  tpl,
  accent
}) => {
  const soft = hexToRgba(accent, 0.14);
  const id = tpl.id;

  return (
    <div className="w-full aspect-[210/148] bg-white rounded-[4px] border border-slate-200 overflow-hidden relative p-2 flex flex-col justify-between select-none">
      {/* Left accent stripe for corporate-stripe */}
      {id === 'corporate-stripe' && (
        <div className="absolute inset-y-0 left-0 w-[4px]" style={{ backgroundColor: accent }} />
      )}

      {/* Outer inner frame for tally-ledger */}
      <div
        className={`flex-1 flex flex-col justify-between ${
          id === 'tally-ledger' ? 'border border-slate-400 p-1' : ''
        } ${id === 'corporate-stripe' ? 'pl-1.5' : ''}`}
      >
        {/* Header Miniature */}
        {id === 'executive-banner' || id === 'bold-obsidian' ? (
          <div
            className="h-5 rounded-[2px] px-1.5 flex items-center justify-between"
            style={{
              backgroundColor: id === 'bold-obsidian' ? '#0F172A' : accent,
              borderBottom: id === 'bold-obsidian' ? `2px solid ${accent}` : 'none'
            }}
          >
            <div className="w-10 h-1.5 rounded-full bg-white/90" />
            <div className="w-6 h-1.5 rounded-full bg-white/75" />
          </div>
        ) : id === 'editorial-serif' ? (
          <div className="flex flex-col items-center gap-0.5 pb-1" style={{ borderBottom: `1.5px solid ${accent}` }}>
            <div className="w-12 h-1.5 rounded-full" style={{ backgroundColor: accent }} />
            <div className="w-8 h-1 rounded-full bg-slate-300" />
          </div>
        ) : id === 'modern-minimal' ? (
          <div className="pt-1 flex justify-between items-center pb-1 border-b border-slate-200" style={{ borderTop: `2.5px solid ${accent}` }}>
            <div className="w-10 h-1.5 rounded-full bg-slate-800" />
            <div className="w-7 h-1.5 rounded-full" style={{ backgroundColor: accent }} />
          </div>
        ) : id === 'split-sidebar' ? (
          <div className="flex gap-1.5 items-stretch">
            <div className="flex-1 space-y-1 pt-0.5">
              <div className="w-10 h-1.5 rounded-full" style={{ backgroundColor: accent }} />
              <div className="w-7 h-1 rounded-full bg-slate-200" />
            </div>
            <div className="w-10 rounded-[3px] p-1 space-y-0.5" style={{ backgroundColor: soft }}>
              <div className="w-6 h-1 rounded-full" style={{ backgroundColor: accent }} />
              <div className="w-7 h-0.5 rounded-full bg-slate-400/60" />
            </div>
          </div>
        ) : id === 'compact-retail' ? (
          <div className="space-y-1">
            <div className="flex justify-between pb-0.5" style={{ borderBottom: `1.5px solid ${accent}` }}>
              <div className="w-10 h-1.5 rounded-full" style={{ backgroundColor: accent }} />
              <div className="w-6 h-1.5 rounded-full bg-slate-800" />
            </div>
            <div className="h-2 rounded-[1px]" style={{ backgroundColor: soft }} />
          </div>
        ) : (
          <div className="flex justify-between items-start pb-1 border-b border-slate-200">
            <div className="space-y-1">
              <div className="w-10 h-1.5 rounded-full" style={{ backgroundColor: accent }} />
              <div className="w-7 h-1 rounded-full bg-slate-200" />
            </div>
            <div className="space-y-1 flex flex-col items-end">
              <div className="w-7 h-1.5 rounded-full bg-slate-800" />
              <div className="w-5 h-1 rounded-full bg-slate-200" />
            </div>
          </div>
        )}

        {/* Party row miniature */}
        <div
          className={`grid grid-cols-2 gap-1 my-1 ${
            id === 'clean-grid' || id === 'classic-crimson' ? 'border border-slate-200 p-1 rounded-[2px]' : ''
          }`}
        >
          <div className="space-y-0.5">
            <div className="w-7 h-1 rounded-full bg-slate-400" />
            <div className="w-9 h-0.5 rounded-full bg-slate-200" />
          </div>
          <div className="space-y-0.5">
            <div className="w-7 h-1 rounded-full bg-slate-400" />
            <div className="w-9 h-0.5 rounded-full bg-slate-200" />
          </div>
        </div>

        {/* Table miniature */}
        <div className="space-y-1">
          <div
            className="h-2 rounded-[1px]"
            style={{
              backgroundColor:
                tpl.defaultHeaderStyle === 'solid'
                  ? id === 'bold-obsidian'
                    ? '#0F172A'
                    : accent
                  : tpl.defaultHeaderStyle === 'tinted'
                  ? soft
                  : 'transparent',
              borderBottom: tpl.defaultHeaderStyle === 'outline' ? `1.5px solid ${accent}` : 'none'
            }}
          />
          <div className="space-y-0.5">
            <div className="h-1 bg-slate-100 rounded-[1px]" />
            <div className="h-1 bg-slate-200/70 rounded-[1px]" />
            <div className="h-1 bg-slate-100 rounded-[1px]" />
          </div>
        </div>

        {/* Grand total bar miniature */}
        <div className="flex justify-end mt-1">
          <div
            className="w-12 h-2 rounded-[1px]"
            style={{
              backgroundColor:
                id === 'bold-obsidian'
                  ? '#0F172A'
                  : id === 'split-sidebar' || id === 'executive-banner'
                  ? accent
                  : soft
            }}
          />
        </div>
      </div>
    </div>
  );
};

export const InvoiceThemeCustomizerModal: React.FC<InvoiceThemeCustomizerModalProps> = ({
  isOpen,
  onClose,
  previewData = null,
  onSaved
}) => {
  const cid = getActiveCompanyId();
  const [draft, setDraft] = useState<InvoiceThemeConfig>(() => loadInvoiceTheme(cid));
  const [hexInput, setHexInput] = useState<string>(() => loadInvoiceTheme(cid).accentColor);
  const [activeTab, setActiveTab] = useState<InspectorTab>('templates');
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit');
  const [fitScale, setFitScale] = useState<number>(0.62);
  const [companyInfo, setCompanyInfo] = useState<any>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const previewViewportRef = useRef<HTMLDivElement>(null);

  // Sync draft when modal opens
  useEffect(() => {
    if (!isOpen) return;
    const loaded = loadInvoiceTheme(cid);
    setDraft(loaded);
    setHexInput(loaded.accentColor);
    setSavedNotice(false);
  }, [isOpen, cid]);

  // Load active company details for realistic sample invoice preview when no real invoice is passed
  useEffect(() => {
    if (!isOpen || previewData || !cid) return;
    let active = true;
    (async () => {
      try {
        const { data } = await supabase.from('companies').select('*').eq('id', cid).maybeSingle();
        if (active && data) setCompanyInfo(data);
      } catch {
        // Fallback to sample company info
      }
    })();
    return () => {
      active = false;
    };
  }, [isOpen, previewData, cid]);

  // Responsive fit-to-pane A4 scaling
  useEffect(() => {
    if (!isOpen) return;
    const el = previewViewportRef.current;
    if (!el) return;

    const recalc = () => {
      const availW = Math.max(300, el.clientWidth - 48);
      const availH = Math.max(380, el.clientHeight - 48);
      const scaleW = availW / A4_WIDTH_PX;
      const scaleH = availH / A4_HEIGHT_PX;
      const next = Math.min(0.92, Math.max(0.36, Math.min(scaleW, scaleH)));
      setFitScale(next);
    };

    recalc();
    const ro = new ResizeObserver(recalc);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isOpen]);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const activeTemplate = getTemplateById(draft.templateId);
  const resolvedPreviewData: GstInvoiceDocumentData =
    previewData || buildSampleGstInvoiceData(companyInfo);

  const effectiveScale = zoomMode === 'fit' ? fitScale : zoomMode === '75' ? 0.75 : 1;

  const handleSelectTemplate = (templateId: InvoiceTemplateId) => {
    const preset = buildPresetForTemplate(templateId, {
      showBankDetails: draft.showBankDetails,
      showAmountInWords: draft.showAmountInWords,
      showSignatureBox: draft.showSignatureBox,
      showTermsFooter: draft.showTermsFooter,
      footerNote: draft.footerNote
    });
    setDraft(preset);
    setHexInput(preset.accentColor);
  };

  const handleAccentChange = (hex: string) => {
    setHexInput(hex);
    if (/^#[0-9A-Fa-f]{6}$/.test(hex.trim())) {
      const normalized = normalizeHexColor(hex);
      setDraft((prev) => ({ ...prev, accentColor: normalized }));
    }
  };

  const handleReset = () => {
    setDraft({ ...DEFAULT_INVOICE_THEME });
    setHexInput(DEFAULT_INVOICE_THEME.accentColor);
  };

  const handleSaveAndApply = () => {
    const saved = saveInvoiceTheme(draft, cid);
    setSavedNotice(true);
    onSaved?.(saved);
    window.setTimeout(() => {
      onClose();
    }, 180);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="GST Invoice Template Theme Customizer"
      className="fixed inset-0 z-[260] flex items-center justify-center p-2 sm:p-4 bg-slate-950/65 backdrop-blur-sm print:hidden"
    >
      <div className="w-full max-w-[1420px] h-[94vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl overflow-hidden flex flex-col">
        {/* Top Studio Bar */}
        <div className="px-5 py-3.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white tracking-tight truncate">
              Change Template Theme
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
              Printable GST Tax Invoice · {activeTemplate.name} · A4 Portrait
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Reset Default</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              Cancel
            </button>

            <button
              type="button"
              onClick={handleSaveAndApply}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-primary hover:bg-primary-dark text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{savedNotice ? 'Applied' : 'Save & Apply Theme'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close theme customizer"
              className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Split Body: Left Live A4 Preview | Right Customization Panel */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* LEFT PANE: Live GST Invoice Preview */}
          <div className="flex-1 min-w-0 min-h-[340px] flex flex-col bg-[#E8ECF2] dark:bg-slate-950 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 overflow-hidden">
            {/* Preview Utility Strip */}
            <div className="px-4 py-2 bg-white/80 dark:bg-slate-900/80 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 min-w-0">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/10"
                  style={{ backgroundColor: draft.accentColor }}
                />
                <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                  Live A4 Preview
                </span>
                <span aria-hidden="true">·</span>
                <span className="truncate">{previewData ? `Invoice ${previewData.invoiceNo || 'Active'}` : 'Sample GST Tax Invoice'}</span>
              </div>

              <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-md shrink-0">
                <button
                  type="button"
                  onClick={() => setZoomMode('fit')}
                  className={`px-2 py-1 text-[11px] font-medium rounded cursor-pointer transition-colors ${
                    zoomMode === 'fit'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Fit
                </button>
                <button
                  type="button"
                  onClick={() => setZoomMode('75')}
                  className={`px-2 py-1 text-[11px] font-medium rounded cursor-pointer transition-colors inline-flex items-center gap-1 ${
                    zoomMode === '75'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <ZoomOut className="w-3 h-3" />
                  <span>75%</span>
                </button>
                <button
                  type="button"
                  onClick={() => setZoomMode('100')}
                  className={`px-2 py-1 text-[11px] font-medium rounded cursor-pointer transition-colors inline-flex items-center gap-1 ${
                    zoomMode === '100'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <ZoomIn className="w-3 h-3" />
                  <span>100%</span>
                </button>
              </div>
            </div>

            {/* Scaled Drafting Canvas */}
            <div
              ref={previewViewportRef}
              className="flex-1 overflow-auto p-6 flex justify-center items-start"
            >
              <div
                style={{
                  width: `${A4_WIDTH_PX * effectiveScale}px`,
                  height: `${A4_HEIGHT_PX * effectiveScale}px`,
                  position: 'relative',
                  flexShrink: 0
                }}
              >
                <div
                  style={{
                    transform: `scale(${effectiveScale})`,
                    transformOrigin: 'top left',
                    width: `${A4_WIDTH_PX}px`,
                    height: `${A4_HEIGHT_PX}px`
                  }}
                  className="shadow-[0_12px_36px_rgba(15,23,42,0.16)] ring-1 ring-slate-900/5"
                >
                  <GstInvoiceDocument data={resolvedPreviewData} theme={draft} />
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT PANE: Customization Controls */}
          <div className="w-full lg:w-[440px] xl:w-[468px] shrink-0 bg-white dark:bg-slate-900 flex flex-col min-h-0 overflow-hidden">
            {/* Inspector Tabs */}
            <div className="p-3 border-b border-slate-200 dark:border-slate-800 shrink-0">
              <div className="grid grid-cols-3 gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                <button
                  type="button"
                  onClick={() => setActiveTab('templates')}
                  className={`inline-flex items-center justify-center gap-1.5 py-2 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    activeTab === 'templates'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <LayoutTemplate className="w-3.5 h-3.5 shrink-0" />
                  <span>Templates (10)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('style')}
                  className={`inline-flex items-center justify-center gap-1.5 py-2 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    activeTab === 'style'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Palette className="w-3.5 h-3.5 shrink-0" />
                  <span>Color &amp; Font</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('layout')}
                  className={`inline-flex items-center justify-center gap-1.5 py-2 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    activeTab === 'layout'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                  <span>Sections</span>
                </button>
              </div>
            </div>

            {/* Inspector Scroll Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-5">
              {/* TAB 1: 10 GST Invoice Theme Templates */}
              {activeTab === 'templates' && (
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Choose a GST Invoice Design
                    </h3>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      10 customizable themes
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    {INVOICE_TEMPLATES.map((tpl) => {
                      const isSelected = draft.templateId === tpl.id;
                      const previewAccent = isSelected ? draft.accentColor : tpl.defaultAccent;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => handleSelectTemplate(tpl.id)}
                          className={`group text-left rounded-lg border p-2.5 transition-all cursor-pointer ${
                            isSelected
                              ? 'border-primary bg-primary/[0.04] dark:bg-primary/10 ring-1 ring-primary/30'
                              : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-white dark:bg-slate-900'
                          }`}
                        >
                          <div className="relative">
                            <TemplateThumbnail tpl={tpl} accent={previewAccent} />
                            {isSelected && (
                              <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-primary text-white flex items-center justify-center shadow-sm">
                                <Check className="w-3 h-3" strokeWidth={2.8} />
                              </span>
                            )}
                          </div>
                          <div className="mt-2.5 flex items-center justify-between gap-1">
                            <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                              {tpl.name}
                            </span>
                            <span className="text-[11px] text-slate-400 dark:text-slate-500 shrink-0">
                              {tpl.category}
                            </span>
                          </div>
                          <p className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2 leading-snug">
                            {tpl.tagline}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* TAB 2: Color, Font & Table Styling */}
              {activeTab === 'style' && (
                <div className="space-y-6">
                  {/* Accent Color Swatches + Custom Picker */}
                  <div>
                    <div className="flex items-center justify-between mb-2.5">
                      <label className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        Invoice Theme Color
                      </label>
                      <button
                        type="button"
                        onClick={() => handleAccentChange(activeTemplate.defaultAccent)}
                        className="text-xs text-primary dark:text-[var(--primary-on-dark)] hover:underline cursor-pointer"
                      >
                        Use template default
                      </button>
                    </div>

                    <div className="grid grid-cols-6 gap-2">
                      {INVOICE_COLOR_SWATCHES.map((sw) => {
                        const active = draft.accentColor.toUpperCase() === sw.hex.toUpperCase();
                        return (
                          <button
                            key={sw.hex}
                            type="button"
                            title={sw.name}
                            aria-label={`Select ${sw.name}`}
                            onClick={() => handleAccentChange(sw.hex)}
                            className={`h-9 rounded-lg flex items-center justify-center cursor-pointer transition-transform border ${
                              active
                                ? 'border-slate-900 dark:border-white scale-105 ring-2 ring-offset-1 ring-slate-400 dark:ring-slate-600'
                                : 'border-black/10 hover:scale-105'
                            }`}
                            style={{ backgroundColor: sw.hex }}
                          >
                            {active && <Check className="w-4 h-4 text-white" strokeWidth={2.8} />}
                          </button>
                        );
                      })}
                    </div>

                    {/* Custom Color Input */}
                    <div className="mt-3 flex items-center gap-2.5">
                      <label className="relative w-10 h-9 rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden cursor-pointer shrink-0">
                        <input
                          type="color"
                          value={draft.accentColor}
                          onChange={(e) => handleAccentChange(e.target.value)}
                          aria-label="Pick custom invoice color"
                          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                        />
                        <span
                          className="block w-full h-full"
                          style={{ backgroundColor: draft.accentColor }}
                        />
                      </label>
                      <input
                        type="text"
                        value={hexInput}
                        onChange={(e) => handleAccentChange(e.target.value.toUpperCase())}
                        maxLength={7}
                        placeholder="#4338CA"
                        className="zp-auth-input flex-1 h-9 px-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono uppercase text-slate-900 dark:text-slate-100 outline-none focus:border-primary"
                      />
                    </div>
                  </div>

                  {/* Font Family Picker */}
                  <div>
                    <label className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-2.5 block">
                      Invoice Font Family
                    </label>
                    <div className="grid grid-cols-1 gap-2">
                      {INVOICE_FONT_OPTIONS.map((fontOpt) => {
                        const isSelected = draft.fontFamily === fontOpt.id;
                        return (
                          <button
                            key={fontOpt.id}
                            type="button"
                            onClick={() => setDraft((prev) => ({ ...prev, fontFamily: fontOpt.id }))}
                            className={`px-3.5 py-2.5 rounded-lg border text-left flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                              isSelected
                                ? 'border-primary bg-primary/[0.04] dark:bg-primary/10'
                                : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                            }`}
                          >
                            <div
                              className="zp-font-sample min-w-0"
                              style={{ '--sample-font': fontOpt.cssFamily } as React.CSSProperties}
                            >
                              <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                                {fontOpt.label}
                              </div>
                              <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                {fontOpt.category} · Tax Invoice ₹83,008.00
                              </div>
                            </div>
                            {isSelected && <Check className="w-4 h-4 text-primary shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Font Scale */}
                  <div>
                    <label className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-2 block">
                      Font Size Scale
                    </label>
                    <div className="grid grid-cols-3 gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                      {(
                        [
                          { id: 'compact', label: 'Compact' },
                          { id: 'standard', label: 'Standard' },
                          { id: 'large', label: 'Large' }
                        ] as Array<{ id: InvoiceFontSize; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDraft((prev) => ({ ...prev, fontSize: opt.id }))}
                          className={`py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                            draft.fontSize === opt.id
                              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Table Header Style */}
                  <div>
                    <label className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-2 block">
                      Table Header Style
                    </label>
                    <div className="grid grid-cols-3 gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                      {(
                        [
                          { id: 'solid', label: 'Solid Fill' },
                          { id: 'tinted', label: 'Soft Tint' },
                          { id: 'outline', label: 'Outline' }
                        ] as Array<{ id: InvoiceHeaderStyle; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDraft((prev) => ({ ...prev, headerStyle: opt.id }))}
                          className={`py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                            draft.headerStyle === opt.id
                              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Table Grid Style */}
                  <div>
                    <label className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-2 block">
                      Table Row &amp; Grid Style
                    </label>
                    <div className="grid grid-cols-3 gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                      {(
                        [
                          { id: 'bordered', label: 'Full Grid' },
                          { id: 'striped', label: 'Striped' },
                          { id: 'minimal', label: 'Minimal' }
                        ] as Array<{ id: InvoiceTableStyle; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDraft((prev) => ({ ...prev, tableStyle: opt.id }))}
                          className={`py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                            draft.tableStyle === opt.id
                              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Corner Radius Style */}
                  <div>
                    <label className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-2 block">
                      Card &amp; Border Corners
                    </label>
                    <div className="grid grid-cols-3 gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                      {(
                        [
                          { id: 'sharp', label: 'Sharp' },
                          { id: 'subtle', label: 'Subtle' },
                          { id: 'rounded', label: 'Rounded' }
                        ] as Array<{ id: InvoiceCornerStyle; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDraft((prev) => ({ ...prev, cornerStyle: opt.id }))}
                          className={`py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                            draft.cornerStyle === opt.id
                              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: Optional Invoice Sections & Declaration */}
              {activeTab === 'layout' && (
                <div className="space-y-5">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-3">
                      Printable Invoice Sections
                    </h3>
                    <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                      {(
                        [
                          {
                            key: 'showAmountInWords' as const,
                            title: 'Grand Total in Words',
                            desc: 'Display Indian currency amount in words below line items'
                          },
                          {
                            key: 'showBankDetails' as const,
                            title: 'Bank & IFSC Details',
                            desc: 'Print company bank account, holder name, and IFSC code'
                          },
                          {
                            key: 'showSignatureBox' as const,
                            title: 'Authorized Signatory Block',
                            desc: 'Include company stamp and authorized signature line'
                          },
                          {
                            key: 'showTermsFooter' as const,
                            title: 'GST Declaration / Terms Footer',
                            desc: 'Append a custom declaration or jurisdiction note at page bottom'
                          }
                        ]
                      ).map((row) => {
                        const checked = draft[row.key];
                        return (
                          <div
                            key={row.key}
                            className="p-3.5 bg-white dark:bg-slate-900 flex items-center justify-between gap-4"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-slate-900 dark:text-white">
                                {row.title}
                              </div>
                              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                {row.desc}
                              </div>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={checked}
                              onClick={() =>
                                setDraft((prev) => ({ ...prev, [row.key]: !prev[row.key] }))
                              }
                              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                                checked ? 'bg-primary' : 'bg-slate-300 dark:bg-slate-700'
                              }`}
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform ${
                                  checked ? 'translate-x-[18px]' : 'translate-x-[3px]'
                                }`}
                              />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {draft.showTermsFooter && (
                    <div>
                      <label className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-1.5 block">
                        Footer Declaration / Terms Text
                      </label>
                      <textarea
                        rows={3}
                        value={draft.footerNote}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, footerNote: e.target.value }))
                        }
                        placeholder="Enter declaration or payment terms..."
                        className="w-full p-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-900 dark:text-slate-100 outline-none focus:border-primary resize-none"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
