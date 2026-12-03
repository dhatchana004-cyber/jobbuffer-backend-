import fs from 'fs';
import { extractTextFromResumeBuffer } from './resumeParser';

function escapeHtml(input: string): string {
  return String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapDocumentHtml(title: string, contentHtml: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 28px 32px;
      background: #ffffff;
      color: #0f172a;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
      font-size: 14px;
      line-height: 1.65;
      word-break: break-word;
    }
    h1, h2, h3, h4 { color: #1e293b; margin: 16px 0 8px; line-height: 1.3; }
    h1 { font-size: 20px; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; }
    h2 { font-size: 16px; color: #312e81; }
    h3 { font-size: 14px; }
    p { margin: 0 0 10px; }
    ul, ol { margin: 0 0 12px; padding-left: 22px; }
    li { margin-bottom: 4px; }
    table { width: 100%; border-collapse: collapse; margin: 12px 0; }
    td, th { border: 1px solid #e2e8f0; padding: 6px 10px; text-align: left; vertical-align: top; }
    a { color: #4f46e5; }
  </style>
</head>
<body>
  ${contentHtml}
</body>
</html>`;
}

/**
 * Convert a .docx or .doc resume on disk into standalone styled HTML for inline browser preview.
 */
export async function buildResumePreviewHtml(filePath: string, displayName: string): Promise<string> {
  let bodyHtml = '';

  if (filePath.toLowerCase().endsWith('.docx')) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mammoth = require('mammoth');
      const result = await mammoth.convertToHtml({ path: filePath });
      if (result?.value && String(result.value).trim()) {
        bodyHtml = String(result.value);
      }
    } catch {
      // Fallback to text extraction below
    }
  }

  if (!bodyHtml) {
    try {
      const buf = fs.readFileSync(filePath);
      const rawText = await extractTextFromResumeBuffer(buf, displayName || filePath);
      const lines = (rawText || '').split(/\r?\n/).filter((l) => l.trim().length > 0);
      bodyHtml =
        lines.length > 0
          ? lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('\n')
          : '<p>Unable to render document preview cleanly. Use Download to open locally.</p>';
    } catch {
      bodyHtml = '<p>Unable to read resume document.</p>';
    }
  }

  return wrapDocumentHtml(displayName || 'Resume Preview', bodyHtml);
}
