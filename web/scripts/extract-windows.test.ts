// SPDX-License-Identifier: Apache-2.0
// Which pages go to OCR and which text wins, as PageTextExtractor.swift has it, with OCR and the PDF layer faked. Runs on
// every computer. extract-windows-api.test.ts runs the real pdf.js and the real Windows OCR API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pdfBytes, pngBytes } from './dev-pdf.ts';
import { ExtractorUnavailable } from './extract.ts';
import {
  chooseText, fieldLines, layerQuality, layersOf, MACOS_OCR_ARGS, macosExtractor, macosOcr, pageTreeUndercounts, OCR_THRESHOLD,
  pdfjsTextExtractor, platformExtractor, SPARSE_THRESHOLD, spawnOcrScript, windowsExtractor, type Ocr, type OcrCommandSpec,
  type PdfDocument, type PdfLayers,
} from './extract-windows.ts';

const never = async () => {
  throw new Error('should not be asked');
};

test('a page is graded as the Mac grades it', async () => {
  assert.equal(await layerQuality('short', never), 'sparse');
  assert.equal(await layerQuality('x'.repeat(OCR_THRESHOLD - 1), never), 'sparse');
  // Mostly glyphs that are no letter: unmapped font codes.
  assert.equal(await layerQuality('\uE000'.repeat(40) + 'x'.repeat(20), never), 'thin');
  // A short sound layer: only the image decides, and only then is it asked.
  const short = 'word '.repeat(20);
  assert.equal(await layerQuality(short, async () => true), 'thin');
  assert.equal(await layerQuality(short, async () => false), 'good');
  // A full page never asks.
  assert.equal(await layerQuality('word '.repeat(SPARSE_THRESHOLD), never), 'good');
});

test('OCR replaces a sparse layer when it reads more, and a thin one only when it reads clearly more', () => {
  assert.deepEqual(chooseText('sparse', 'DOE000123', 'A whole page of scanned text'), { text: 'A whole page of scanned text', ocr: true });
  assert.deepEqual(chooseText('sparse', 'Cover sheet', 'Cover'), { text: 'Cover sheet', ocr: false });
  assert.deepEqual(chooseText('sparse', 'Cover sheet', ''), { text: 'Cover sheet', ocr: false });
  const layer = 'a'.repeat(100);
  assert.deepEqual(chooseText('thin', layer, 'b'.repeat(149)), { text: layer, ocr: false });
  assert.deepEqual(chooseText('thin', layer, 'b'.repeat(150)), { text: 'b'.repeat(150), ocr: true });
});

const fakeLayers = (pages: { text: string; quality: 'good' | 'sparse' | 'thin' }[]): PdfLayers => async () => pages.map((page, index) => ({ n: index + 1, ...page }));

test('a PDF keeps its good pages, and only its doubtful ones go to OCR, in one call', async () => {
  const good = 'word '.repeat(200);
  const calls: (readonly number[] | null)[] = [];
  const ocr: Ocr = async (_file, pages) => {
    calls.push(pages);
    return new Map(pages!.map((n) => [n, `Scanned text read from page ${n} of this document`]));
  };
  const layers = fakeLayers([{ text: good, quality: 'good' }, { text: '', quality: 'sparse' }, { text: 'Stamp 12', quality: 'sparse' }, { text: 'word '.repeat(30), quality: 'thin' }]);
  const pages = await windowsExtractor(ocr, layers)('C:\\cache\\000001.pdf');
  assert.deepEqual(calls, [[2, 3, 4]]);
  assert.deepEqual(pages[0], { n: 1, text: good, ocr: false });
  assert.deepEqual(pages.slice(1).map((page) => page.ocr), [true, true, false]);
  assert.equal(pages[1]!.text, 'Scanned text read from page 2 of this document');
  assert.equal(pages[3]!.text, 'word '.repeat(30), 'OCR read less than half again as much, so the layer stays');
});

test('a PDF with only good pages never starts OCR', async () => {
  const pages = await windowsExtractor(never, fakeLayers([{ text: 'word '.repeat(200), quality: 'good' }]))('a.pdf');
  assert.equal(pages[0]!.ocr, false);
});

test('pdfjsTextExtractor reads good PDF layers without Swift or OCR and fails closed on scanned pages', async () => {
  const good = 'word '.repeat(200);
  const pages = await pdfjsTextExtractor(fakeLayers([{ text: good, quality: 'good' }]))('a.pdf');
  assert.deepEqual(pages, [{ n: 1, text: good, ocr: false }]);
  await assert.rejects(pdfjsTextExtractor(fakeLayers([{ text: '', quality: 'sparse' }]))('scan.pdf'), ExtractorUnavailable);
  await assert.rejects(pdfjsTextExtractor(never)('photo.png'), ExtractorUnavailable);
});

test('an image is one page of OCR, and a failure there is the file\'s', async () => {
  const pages = await windowsExtractor(async (_file, requested) => {
    assert.equal(requested, null);
    return new Map([[1, 'From the photo']]);
  }, never)('C:\\cache\\000002.JPG');
  assert.deepEqual(pages, [{ n: 1, text: 'From the photo', ocr: true }]);

  await assert.rejects(windowsExtractor(async () => { throw new ExtractorUnavailable('no language'); }, fakeLayers([{ text: '', quality: 'sparse' }]))('a.pdf'), ExtractorUnavailable);
});

test('a PDF with no pages fails, and never reads as a clean file', async () => {
  await assert.rejects(windowsExtractor(never, fakeLayers([]))('a.pdf'), { message: 'pdf failed: unreadable' });
});

test('each page is graded where it is read, and let go once it is', async () => {
  const cleaned: number[] = [];
  const asked: number[] = [];
  const doc: PdfDocument = {
    numPages: 2,
    getPage: async (n) => ({
      getTextContent: async () => ({ items: n === 1 ? [{ str: 'word '.repeat(200), transform: [0, 0, 0, 0, 0, 0] }] : [{ str: 'word '.repeat(30), transform: [0, 0, 0, 0, 0, 0] }, { type: 'beginMarkedContent' }] }),
      getOperatorList: async () => {
        asked.push(n);
        return { fnArray: [7] };
      },
      cleanup: () => cleaned.push(n),
    }),
  };
  const layers = await layersOf(doc, new Set([7]));
  assert.deepEqual(layers.map((page) => [page.n, page.quality]), [[1, 'good'], [2, 'thin']]);
  assert.deepEqual(asked, [2], 'a full page never asks whether it holds an image');
  assert.deepEqual(cleaned, [1, 2]);
});

test('form field values ride after the page text, apart from its grade (#347)', async () => {
  assert.equal(fieldLines([{ fieldType: 'Tx', fieldValue: ' Jane Doe ' }, { fieldType: 'Ch', fieldValue: ['Delaware', ''] }, { fieldType: 'Btn', fieldValue: 'Yes' }, { fieldType: 'Tx', fieldValue: 7 }, null]), 'Jane Doe\nDelaware');
  const doc: PdfDocument = {
    numPages: 2,
    getPage: async (n) => ({
      getTextContent: async () => ({ items: [{ str: 'word '.repeat(200), transform: [0, 0, 0, 0, 0, 0] }] }),
      getOperatorList: async () => ({ fnArray: [] }),
      getAnnotations: async () => (n === 1 ? [{ fieldType: 'Tx', fieldValue: 'Harbor Labs' }] : []),
      cleanup: () => undefined,
    }),
  };
  const layers = await layersOf(doc, new Set());
  assert.deepEqual(layers.map((page) => [page.quality, page.fields]), [['good', 'Harbor Labs'], ['good', undefined]]);
  const pages = await windowsExtractor(async () => new Map(), async () => [{ n: 1, text: 'Body', quality: 'good', fields: 'Harbor Labs' }, { n: 2, text: '', quality: 'sparse', fields: 'Doe' }])('a.pdf');
  assert.deepEqual(pages.map((page) => page.text), ['Body\nHarbor Labs', 'Doe']);
});

test('a page tree node with more kids than its /Count is caught (#349)', () => {
  assert.equal(pageTreeUndercounts('1 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 1 >>\nendobj'), true);
  assert.equal(pageTreeUndercounts('<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'), false);
  assert.equal(pageTreeUndercounts('<< /Count 1 /Kids [ 3 0 R\n4 0 R ] /Type /Pages >>'), true, 'keys in any order, refs across lines');
  assert.equal(pageTreeUndercounts('<< /Type /Pages /Kids [5 0 R] /Count 7 >>'), false, 'a node over intermediate nodes counts their leaves');
  assert.equal(pageTreeUndercounts('<< /Type /Page /Parent 2 0 R >>'), false, 'a page is not a page tree node');
});

test('platformExtractor routes win32, darwin and other platforms, failing closed on linux when OCR is needed', async () => {
  const tag = (label: string) => () => async () => [{ n: 1, text: label, ocr: false }];
  assert.deepEqual(await platformExtractor('win32', { win32: tag('win'), darwin: tag('mac'), other: tag('other') })('a.pdf'), [{ n: 1, text: 'win', ocr: false }]);
  assert.deepEqual(await platformExtractor('darwin', { win32: tag('win'), darwin: tag('mac'), other: tag('other') })('a.pdf'), [{ n: 1, text: 'mac', ocr: false }]);
  assert.deepEqual(await platformExtractor('linux', { win32: tag('win'), darwin: tag('mac'), other: tag('other') })('a.pdf'), [{ n: 1, text: 'other', ocr: false }]);
  await assert.rejects(platformExtractor('linux')('uncached-photo.png'), ExtractorUnavailable);
});

test('macosOcr passes arguments safely without path interpolation, batches PDF pages and handles images and short PDFs', async () => {
  const seen: OcrCommandSpec[] = [];
  const runner = async (spec: OcrCommandSpec): Promise<Map<number, string>> => {
    seen.push(spec);
    const pagesArg = spec.args.at(-1) ?? '';
    if (pagesArg === '') return new Map([[1, 'Receipt Total $42.00']]);
    return new Map(pagesArg.split(',').map((s) => [Number(s), `Page ${s}`]));
  };
  const ocr = macosOcr(5000, runner);
  const weirdPath = "dir with spaces/O'Brien; $(echo nope).png";
  const imgPages = await macosExtractor(ocr, never)(weirdPath);
  assert.deepEqual(imgPages, [{ n: 1, text: 'Receipt Total $42.00', ocr: true }]);
  const [imgCall] = seen;
  assert.ok(imgCall);
  assert.equal(imgCall.command, '/usr/bin/osascript');
  assert.deepEqual(imgCall.args.slice(0, MACOS_OCR_ARGS.length), [...MACOS_OCR_ARGS]);
  assert.equal(imgCall.args[3], path.resolve(weirdPath));
  assert.equal(imgCall.args[5], '');
  assert.equal(imgCall.stdin.includes(weirdPath), false);

  const many = Array.from({ length: 25 }, (_, i) => i + 1);
  const read = await ocr('scan.pdf', many);
  assert.equal(read.size, 25);
  assert.deepEqual(seen.slice(1).map((s) => s.args[5]), ['1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20', '21,22,23,24,25']);

  // Born-digital short PDF (< 50 chars): macosExtractor runs OCR instead of throwing ExtractorUnavailable and keeps crisp layer when Vision reads no more.
  const shortPdf = await macosExtractor(async () => new Map([[1, 'Short']]), fakeLayers([{ text: 'Short cover.', quality: 'sparse' }]))('short.pdf');
  assert.deepEqual(shortPdf, [{ n: 1, text: 'Short cover.', ocr: false }]);

  // Fail closed when OCR runner throws (exit != 0 / corrupt file).
  await assert.rejects(macosExtractor(macosOcr(5000, async () => { throw new Error('ocr failed: unreadable'); }), fakeLayers([{ text: '', quality: 'sparse' }]))('bad.pdf'), {
    message: 'ocr failed: unreadable',
  });
});

test('spawnOcrScript parses JSON output and fails closed on errors, timeouts and missing binaries', async () => {
  const ok = await spawnOcrScript({
    command: process.execPath,
    args: ['-e', 'process.stdout.write(JSON.stringify([{ n: 1, text: "Hello" }]))'],
    stdin: '',
    timeoutMs: 5000,
    unavailableMessage: 'missing',
  });
  assert.equal(ok.get(1), 'Hello');

  await assert.rejects(spawnOcrScript({
    command: process.execPath,
    args: ['-e', 'process.exit(2)'],
    stdin: '',
    timeoutMs: 5000,
    unavailableMessage: 'missing',
  }), { message: 'ocr failed: unreadable' });

  await assert.rejects(spawnOcrScript({
    command: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 5000)'],
    stdin: '',
    timeoutMs: 50,
    unavailableMessage: 'missing',
  }), { message: 'ocr failed: timeout' });

  await assert.rejects(spawnOcrScript({
    command: '/nonexistent-ocr-command-for-test',
    args: [],
    stdin: '',
    timeoutMs: 5000,
    unavailableMessage: 'missing ocr runner',
  }), ExtractorUnavailable);

  if (process.platform === 'darwin') {
    const dir = await mkdtemp(path.join(tmpdir(), 'legallas-macos-ocr-'));
    try {
      const png = path.join(dir, 'blank.png');
      await writeFile(png, pngBytes(96, 64, ['FAF7F0', 'A98B4F', '1F3A2E']));
      const pngPages = await macosExtractor(macosOcr(), never)(png);
      assert.deepEqual(pngPages, [{ n: 1, text: '', ocr: true }]);

      const short = path.join(dir, 'short.pdf');
      await writeFile(short, pdfBytes([['Harbor Labs Cover']]));
      const [shortPage] = await macosExtractor(macosOcr(), async () => [{ n: 1, text: 'Harbor Labs Cover', quality: 'sparse' }])(short);
      assert.equal(shortPage?.text, 'Harbor Labs Cover');

      const bad = path.join(dir, 'corrupt.png');
      await writeFile(bad, 'not an image');
      await assert.rejects(macosExtractor(macosOcr(), never)(bad), { message: 'ocr failed: unreadable' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});
