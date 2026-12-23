'use strict';

function pdfEscape(line) {
  return String(line).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function buildSimplePdf(text) {
  const pages = String(text).split('\f');
  const fontSize = 8;
  const leading = 10;
  const charWidth = 5; // Courier is 0.6em; 8pt * 0.6 = 4.8, round up
  let maxLen = 1;
  let maxLines = 1;
  for (const page of pages) {
    const lines = page.split(/\r?\n/);
    maxLines = Math.max(maxLines, lines.length);
    for (const line of lines) maxLen = Math.max(maxLen, line.length);
  }
  const width = Math.max(612, maxLen * charWidth + 72);
  const height = Math.max(792, maxLines * leading + 72);

  const pageObjIds = [];
  const contentObjIds = [];
  let nextId = 3;
  for (let i = 0; i < pages.length; i += 1) {
    pageObjIds.push(nextId);
    nextId += 1;
    contentObjIds.push(nextId);
    nextId += 1;
  }
  const fontId = nextId;
  const kids = pageObjIds.map((id) => `${id} 0 R`).join(' ');

  const objs = [];
  objs[1] = '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n';
  objs[2] = `2 0 obj << /Type /Pages /Kids [${kids}] /Count ${pages.length} >> endobj\n`;

  pages.forEach((pageText, i) => {
    const lines = pageText.split(/\r?\n/);
    const contentLines = ['BT', `/F1 ${fontSize} Tf`, `36 ${height - 36} Td`];
    lines.forEach((line, lineIndex) => {
      const safe = pdfEscape(line);
      if (lineIndex === 0) contentLines.push(`(${safe}) Tj`);
      else contentLines.push(`0 -${leading} Td (${safe}) Tj`);
    });
    contentLines.push('ET');
    const stream = contentLines.join('\n');
    objs[pageObjIds[i]] =
      `${pageObjIds[i]} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents ${contentObjIds[i]} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >> endobj\n`;
    objs[contentObjIds[i]] =
      `${contentObjIds[i]} 0 obj << /Length ${Buffer.byteLength(stream)} >> stream\n${stream}\nendstream endobj\n`;
  });
  objs[fontId] = `${fontId} 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Courier >> endobj\n`;

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 1; i <= fontId; i += 1) {
    offsets[i] = Buffer.byteLength(pdf);
    pdf += objs[i];
  }
  const xrefStart = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${fontId + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= fontId; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${fontId + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf);
}

module.exports = { buildSimplePdf };
