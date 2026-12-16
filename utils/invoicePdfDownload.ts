import { toCanvas } from 'html-to-image';
import { jsPDF } from 'jspdf';

export interface DownloadInvoicePdfOptions {
  element: HTMLElement;
  docTitle?: string;
  invoiceNo?: string;
  customerName?: string;
}

function sanitizeFilePart(value: string): string {
  return value
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '-')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
}

export function buildInvoicePdfFilename(options: {
  docTitle?: string;
  invoiceNo?: string;
  customerName?: string;
}): string {
  const parts = [
    sanitizeFilePart(options.docTitle || 'Tax_Invoice'),
    sanitizeFilePart(options.invoiceNo || ''),
    sanitizeFilePart((options.customerName || '').slice(0, 32))
  ].filter(Boolean);

  const base = parts.length > 0 ? parts.join('_') : 'GST_Tax_Invoice';
  return `${base}.pdf`;
}

/**
 * Captures the rendered A4 GST invoice DOM element at crisp 300-DPI quality
 * preserving the exact selected template layout, colors, borders, and fonts,
 * and downloads it directly as an A4 portrait PDF to the user's computer.
 */
export async function downloadInvoiceElementAsPdf(
  options: DownloadInvoicePdfOptions
): Promise<string> {
  const { element, docTitle, invoiceNo, customerName } = options;

  if (typeof document !== 'undefined' && 'fonts' in document) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed even if font readiness cannot be awaited
    }
  }

  const width = element.offsetWidth || 794;
  const height = element.offsetHeight || 1123;

  const baseRenderOptions = {
    width,
    height,
    canvasWidth: Math.round(width * 3),
    canvasHeight: Math.round(height * 3),
    pixelRatio: 3,
    backgroundColor: '#ffffff',
    cacheBust: false,
    style: {
      margin: '0',
      boxShadow: 'none',
      transform: 'none'
    }
  };

  let canvas: HTMLCanvasElement;
  try {
    canvas = await toCanvas(element, baseRenderOptions);
  } catch (err) {
    // Graceful fallback if external font stylesheet cannot be inlined (e.g., offline mode)
    console.warn('Retrying invoice PDF render without external font embedding:', err);
    canvas = await toCanvas(element, {
      ...baseRenderOptions,
      skipFonts: true
    });
  }

  const imgData = canvas.toDataURL('image/png', 1.0);
  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true
  });

  const pageWidth = pdf.internal.pageSize.getWidth(); // 210mm
  const pageHeight = pdf.internal.pageSize.getHeight(); // 297mm

  pdf.addImage(imgData, 'PNG', 0, 0, pageWidth, pageHeight, undefined, 'FAST');

  const fileName = buildInvoicePdfFilename({ docTitle, invoiceNo, customerName });
  pdf.save(fileName);
  return fileName;
}
