'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const PDFTOTEXT_OPTS = {
  timeout: 15000,
  maxBuffer: 5 * 1024 * 1024,
};

function pdftotextError(err) {
  if (err && err.code === 'ENOENT') {
    return new Error('pdftotext is not installed. Install poppler-utils to parse pay stub PDFs.');
  }
  return new Error(`pdftotext failed: ${err.message}`);
}

function runPdftotext(args, stdinBuffer) {
  return new Promise((resolve, reject) => {
    const child = execFile('pdftotext', args, PDFTOTEXT_OPTS, (err, stdout) => {
      if (err) {
        reject(pdftotextError(err));
        return;
      }
      resolve(stdout);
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
  try {
    return await pdfToTextFromStdin(buffer);
  } catch (stdinErr) {
    if (!options.dataDir) throw stdinErr;
    try {
      return await pdfToTextFromDataDir(buffer, options.dataDir);
    } catch (fileErr) {
      throw fileErr;
    }
  }
}

module.exports = { pdfToText, pdfToTextFromStdin, pdfToTextFromDataDir };
