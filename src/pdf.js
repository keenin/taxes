'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const PDFTOTEXT_OPTS = {
  timeout: 15000,
  maxBuffer: 5 * 1024 * 1024,
  encoding: 'utf8',
};

function pdftotextError(err, stderr) {
  if (err && err.code === 'ENOENT') {
    return new Error('pdftotext is not installed. Install poppler-utils to parse pay stub PDFs.');
  }
  const detail = String(stderr || (err && err.message) || 'unknown error').trim();
  return new Error(`pdftotext failed: ${detail}`);
}

function looksLikePdf(buffer) {
  if (!buffer || buffer.length < 5) return false;
  const head = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('latin1');
  return head.includes('%PDF');
}

function runPdftotext(args, stdinBuffer) {
  return new Promise((resolve, reject) => {
    const child = execFile('pdftotext', args, PDFTOTEXT_OPTS, (err, stdout, stderr) => {
      if (err) {
        reject(pdftotextError(err, stderr));
        return;
      }
      const text = String(stdout || '');
      if (!text.trim()) {
        reject(new Error('pdftotext produced no text from this PDF.'));
        return;
      }
      resolve(text);
    });
    if (stdinBuffer) {
      child.stdin.on('error', () => {});
      child.stdin.end(stdinBuffer);
    }
  });
}

async function pdfToTextFromStdin(buffer) {
  return runPdftotext(['-layout', '-', '-'], buffer);
}

async function pdfToTextFromDataDir(buffer, dataDir) {
  if (!dataDir) {
    throw new Error('DATA_DIR is required to extract PDF text from a temporary file.');
  }
  const tmpRoot = path.join(dataDir, 'tmp');
  await fs.promises.mkdir(tmpRoot, { recursive: true });
  const tmpDir = await fs.promises.mkdtemp(path.join(tmpRoot, 'stub-'));
  const tmpFile = path.join(tmpDir, 'stub.pdf');
  try {
    await fs.promises.writeFile(tmpFile, buffer);
    return await runPdftotext(['-layout', tmpFile, '-']);
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
}

async function pdfToText(buffer, options = {}) {
  if (!looksLikePdf(buffer)) {
    throw new Error('Uploaded file is not a PDF.');
  }
  // Prefer a seekable temp file under DATA_DIR. Some PDFs fail when poppler
  // reads a non-seekable stdin pipe, and systemd ProtectSystem=strict only
  // allows writes under DATA_DIR.
  if (options.dataDir) {
    try {
      return await pdfToTextFromDataDir(buffer, options.dataDir);
    } catch (fileErr) {
      try {
        return await pdfToTextFromStdin(buffer);
      } catch {
        throw fileErr;
      }
    }
  }
  return pdfToTextFromStdin(buffer);
}

module.exports = { pdfToText, pdfToTextFromStdin, pdfToTextFromDataDir, looksLikePdf };
