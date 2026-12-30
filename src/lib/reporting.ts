import { Platform } from 'react-native';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';

type ReportSection = {
  title: string;
  headers: readonly unknown[];
  rows: readonly (readonly unknown[])[];
};

const escapeHtml = (value: unknown) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const escapeCsv = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;

export function withdrawalStatusLabel(status: string) {
  switch (status) {
    case 'processing':
      return 'Processing';
    case 'paid':
      return 'Paid';
    case 'failed':
      return 'Failed';
    default:
      return status;
  }
}

export function downloadCsv(filename: string, rows: readonly (readonly unknown[])[]) {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return false;

  const content = rows.map((row) => row.map(escapeCsv).join(',')).join('\r\n');
  const blob = new Blob([`\uFEFF${content}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return true;
}

export async function createPdfAndShare(
  title: string,
  subtitle: string,
  metrics: readonly (readonly [string, string | number])[],
  sections: readonly ReportSection[],
) {
  const metricHtml = metrics
    .map(([label, value]) => `<div class="metric"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(value)}</span></div>`)
    .join('');
  const sectionsHtml = sections
    .map(({ title: sectionTitle, headers, rows }) => {
      const headerHtml = headers.map((header) => `<th>${escapeHtml(header)}</th>`).join('');
      const rowsHtml = rows
        .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`)
        .join('');
      return `<section><h2>${escapeHtml(sectionTitle)}</h2><table><thead><tr>${headerHtml}</tr></thead><tbody>${rowsHtml}</tbody></table></section>`;
    })
    .join('');
  const html = `<!doctype html>
    <html>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <style>
          body { font-family: Arial, sans-serif; color: #1f2937; padding: 24px; }
          h1 { margin-bottom: 4px; }
          .subtitle { color: #64748b; margin-top: 0; }
          .metrics { display: flex; flex-wrap: wrap; gap: 12px; margin: 24px 0; }
          .metric { display: flex; flex-direction: column; gap: 6px; min-width: 140px; padding: 12px; border: 1px solid #e2e8f0; border-radius: 8px; }
          section { margin-top: 24px; }
          table { border-collapse: collapse; width: 100%; font-size: 10px; }
          th, td { border: 1px solid #cbd5e1; padding: 6px; text-align: left; overflow-wrap: anywhere; }
          th { background: #f1f5f9; }
          @media print { body { padding: 0; } }
        </style>
      </head>
      <body>
        <h1>${escapeHtml(title)}</h1>
        <p class="subtitle">${escapeHtml(subtitle)}</p>
        <div class="metrics">${metricHtml}</div>
        ${sectionsHtml}
      </body>
    </html>`;

  if (Platform.OS === 'web') {
    await Print.printAsync({ html });
    return;
  }

  const { uri } = await Print.printToFileAsync({ html });
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('Sharing is not available on this device.');
  }
  await Sharing.shareAsync(uri, { mimeType: 'application/pdf', UTI: '.pdf' });
}

export async function createPdfDownload(
  title: string,
  subtitle: string,
  metrics: readonly (readonly [string, string | number])[],
  sections: readonly ReportSection[],
  filename: string,
) {
  if (Platform.OS !== 'web') {
    await createPdfAndShare(title, subtitle, metrics, sections);
    return;
  }

  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 42;
  const contentWidth = pageWidth - margin * 2;
  let y = margin;

  const ensureSpace = (height: number) => {
    if (y + height <= pageHeight - margin) return;
    pdf.addPage();
    y = margin;
  };

  const writeText = (text: string, size: number, fontStyle: 'normal' | 'bold', color: [number, number, number]) => {
    pdf.setFont('helvetica', fontStyle);
    pdf.setFontSize(size);
    pdf.setTextColor(...color);
    const lines = pdf.splitTextToSize(text, contentWidth) as string[];
    ensureSpace(lines.length * (size + 4));
    pdf.text(lines, margin, y);
    y += lines.length * (size + 4);
  };

  writeText(title, 20, 'bold', [31, 41, 55]);
  y += 4;
  writeText(subtitle, 11, 'normal', [100, 116, 139]);
  y += 14;

  metrics.forEach(([label, value]) => {
    writeText(label.toUpperCase(), 8, 'bold', [148, 163, 184]);
    writeText(String(value), 12, 'bold', [31, 41, 55]);
    y += 8;
  });

  sections.forEach(({ title: sectionTitle, headers, rows }) => {
    y += 10;
    writeText(sectionTitle, 14, 'bold', [31, 41, 55]);
    y += 8;
    rows.forEach((row) => {
      const label = String(row[0] ?? '');
      const value = String(row[1] ?? '');
      writeText(label.toUpperCase(), 8, 'bold', [148, 163, 184]);
      writeText(value, 11, 'normal', [55, 65, 81]);
      y += 8;
    });
    if (headers.length > 0) {
      y += 4;
    }
  });

  pdf.save(filename.endsWith('.pdf') ? filename : `${filename}.pdf`);
}
