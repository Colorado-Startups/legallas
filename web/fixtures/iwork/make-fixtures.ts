#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Rebuilds the iWork test files from invented text. Run it by hand on a Mac with Pages, Numbers and Keynote:
//
//   node web/fixtures/iwork/make-fixtures.ts
//
// Each app saves a real file, then this keeps only the parts that hold the document, so no theme image, preview or
// style sheet of Apple's lands in this repository. Close the apps yourself afterwards; an imported file can leave a
// dialog open. The password-protected form is not committed, because a pattern scan cannot read encrypted parts:
// iwork.test.ts builds that case itself.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

const HERE = import.meta.dirname;
const KEEP = /^Index\/(?!DocumentStylesheet|TemplateSlide|ThemePreview|Metadata|ViewState|AnnotationAuthorStorage|DocumentMetadata).*\.iwa$/;
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const FILLER = 'Every word of this sample is made up and refers to nothing real at all.';
const DOS_2026_01_01 = ((2026 - 1980) << 9) | (1 << 5) | 1;

const wordPart = (tag: string, body: string) => `<?xml version="1.0"?><w:${tag} ${W}>${body}</w:${tag}>`;
const runText = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** Writes a ZIP archive using Node built-ins (STORED for iWork parts with zero extra bytes, DEFLATED for .docx). */
export function writeZip(filePath: string, entries: readonly { name: string; data: Buffer }[], deflate: boolean): void {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data) >>> 0;
    const body = deflate ? deflateRawSync(data) : data;
    const method = deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_2026_01_01, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_2026_01_01, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE((0o600 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, body);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  writeFileSync(filePath, Buffer.concat([...locals, directory, end]));
}

/** Reads every entry from a ZIP archive via its central directory (supports stored and deflated entries). */
export function readZip(filePath: string): Map<string, Buffer> {
  const buf = readFileSync(filePath);
  const floor = Math.max(0, buf.length - 22 - 0xffff);
  let eocd = -1;
  for (let at = buf.length - 22; at >= floor; at--) {
    if (buf.readUInt32LE(at) === 0x06054b50) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) throw new Error(`Not a ZIP file: ${filePath}`);
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('Bad central directory header');
    const method = buf.readUInt16LE(at + 10);
    const compSize = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const skip = nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    const localAt = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    if (buf.readUInt32LE(localAt) !== 0x04034b50) throw new Error('Bad local file header');
    const start = localAt + 30 + buf.readUInt16LE(localAt + 26) + buf.readUInt16LE(localAt + 28);
    const raw = buf.subarray(start, start + compSize);
    if (method === 0) out.set(name, Buffer.from(raw));
    else if (method === 8) out.set(name, inflateRawSync(raw));
    else throw new Error(`Unsupported ZIP method ${method}`);
    at += 46 + skip;
  }
  return out;
}

/** Builds a Word file with a header, footer, footnote, comment, tracked change, table, page breaks and astral chars. */
export function writeWordSource(filePath: string): void {
  const author = 'w:author="Sample Author" w:date="2026-01-02T03:04:05Z"';
  const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  const body = [
    runText('DOETITLE Invented Agreement'),
    '<w:p><w:r><w:t xml:space="preserve">DOEFOOTREF sentence with a note</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r><w:r><w:t xml:space="preserve"> after it.</w:t></w:r></w:p>',
    '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>DOECOMMENTED words here</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>',
    `<w:p><w:r><w:t xml:space="preserve">DOEKEPT \u{1F600}\u{1D49C} stays </w:t></w:r><w:del w:id="5" ${author}><w:r><w:delText>DOEDELETED</w:delText></w:r></w:del><w:ins w:id="6" ${author}><w:r><w:t>DOEINSERTED</w:t></w:r></w:ins></w:p>`,
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>DOETABLEA</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>DOETABLEB</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    runText(`DOEPAGEONE end of the first page. ${FILLER}`),
    pageBreak,
    runText(`DOEPAGETWO start of the second page. ${FILLER}`),
    pageBreak,
    runText(`DOEPAGETHREE start of the third page. ${FILLER}`),
    '<w:sectPr><w:headerReference w:type="default" r:id="rId10"/><w:footerReference w:type="default" r:id="rId11"/></w:sectPr>',
  ].join('');
  const parts: [string, string][] = [
    ['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/><Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>'],
    ['_rels/.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/_rels/document.xml.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/footnotes" Target="footnotes.xml"/><Relationship Id="rId2" Type="${REL}/comments" Target="comments.xml"/><Relationship Id="rId10" Type="${REL}/header" Target="header1.xml"/><Relationship Id="rId11" Type="${REL}/footer" Target="footer1.xml"/></Relationships>`],
    ['word/document.xml', wordPart('document', `<w:body>${body}</w:body>`)],
    ['word/footnotes.xml', wordPart('footnotes', '<w:footnote w:type="separator" w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="1"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> DOEFOOTNOTE invented note text</w:t></w:r></w:p></w:footnote>')],
    ['word/comments.xml', wordPart('comments', `<w:comment w:id="0" ${author} w:initials="SA"><w:p><w:r><w:t>DOECOMMENTTEXT invented remark</w:t></w:r></w:p></w:comment>`)],
    ['word/header1.xml', wordPart('hdr', '<w:p><w:r><w:t>DOEHEADER invented header</w:t></w:r></w:p>')],
    ['word/footer1.xml', wordPart('ftr', '<w:p><w:r><w:t>DOEFOOTER invented footer</w:t></w:r></w:p>')],
  ];
  writeZip(filePath, parts.map(([name, text]) => ({ name, data: Buffer.from(text, 'utf8') })), true);
}

/** Keeps the document's parts, stored, with a fixed date, so the same content gives the same bytes. */
export function trim(source: string, dest: string): void {
  const kept = [...readZip(source).entries()]
    .filter(([name]) => KEEP.test(name))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, data]) => ({ name, data }));
  writeZip(dest, kept, false);
}

const osascript = (source: string, ...args: string[]) =>
  execFileSync('osascript', ['-e', source, ...args], { stdio: 'inherit', timeout: 240_000 });

const saveFront = (app: string, filePath: string) =>
  osascript(`on run argv\ntell application id "com.apple.${app}"\nsave front document in POSIX file (item 1 of argv)\nclose front document saving no\nend tell\nend run`, filePath);

const NOTES = `on run argv
tell application id "com.apple.Pages"
set d to make new document
tell d
set body text to "DOEBODYONE an invented first paragraph." & return & "DOEBODYTWO an invented second paragraph."
tell page 1
make new text item with properties {object text:"DOETEXTBOX floating note"}
set t to make new table with properties {row count:2, column count:2}
tell t
set value of cell 1 of row 1 to "DOECELLA"
set value of cell 2 of row 1 to "DOECELLB"
set value of cell 1 of row 2 to 1234.5
end tell
end tell
end tell
save d in POSIX file (item 1 of argv)
close d saving no
end tell
end run`;

const LEDGER = `on run argv
tell application id "com.apple.Numbers"
set d to make new document
tell d
tell sheet 1
set name to "DOESHEETONE"
tell table 1
set name to "DOETABLEONE"
set row count to 8
set column count to 6
set value of cell "A1" to "Label"
set value of cell "B1" to "Amount"
set value of cell "A2" to "DOESTRING"
set value of cell "B2" to 1234.5
set format of cell "B2" to currency
set value of cell "A3" to "DOEPERCENT"
set value of cell "B3" to 0.25
set format of cell "B3" to percent
set value of cell "A4" to "DOEDATE"
set value of cell "B4" to date "Tuesday, March 3, 2026 at 12:00:00 AM"
set value of cell "A5" to "DOEFORMULA"
set value of cell "B5" to "=B2*2"
set value of cell "A6" to "DOECHECK"
set format of cell "B6" to checkbox
set value of cell "B6" to true
set value of cell "A7" to "DOEPLAIN"
set value of cell "B7" to 42
set value of cell "C2" to "DOEMERGED"
merge range "C2:D3"
set value of cell "F8" to "DOEFARCELL"
end tell
set t2 to make new table with properties {name:"DOETABLETWO", row count:2, column count:2}
tell t2
set value of cell "A1" to "DOESECONDTABLE"
end tell
end tell
set s2 to make new sheet with properties {name:"DOESHEETTWO"}
tell s2
tell table 1
set value of cell "A1" to "DOESECONDSHEET"
end tell
end tell
end tell
save d in POSIX file (item 1 of argv)
close d saving no
end tell
end run`;

const DECK = `on run argv
tell application id "com.apple.Keynote"
set d to make new document
tell d
set s1 to slide 1
set s2 to make new slide with properties {base layout:master slide "Title & Bullets"}
set s3 to make new slide with properties {base layout:master slide "Title & Bullets"}
set s4 to make new slide with properties {base layout:master slide "Title & Bullets"}
set object text of default title item of s1 to "DOESLIDEFIRST title"
set object text of default title item of s2 to "DOESLIDESECOND title"
set object text of default body item of s2 to "DOEBULLET one" & return & "DOEBULLET two"
set presenter notes of s2 to "DOENOTES invented speaker note"
set object text of default title item of s3 to "DOESLIDETHIRD title"
tell s3
set t to make new table with properties {row count:2, column count:2}
tell t
set value of cell 1 of row 1 to "DOESLIDETABLE"
end tell
make new text item with properties {object text:"DOESLIDETEXTBOX"}
end tell
set object text of default title item of s4 to "DOESLIDESKIPPED title"
set skipped of s4 to true
move s3 to before s2
end tell
save d in POSIX file (item 1 of argv)
close d saving no
end tell
end run`;

// Built cell by cell, not imported: a table imported from a CSV keeps that file's full path inside the document.
const ROWS = `on run argv
tell application id "com.apple.Numbers"
set d to make new document
tell d
tell sheet 1
tell table 1
set name to "DOEROWS"
set header column count to 0
set column count to 3
set row count to 301
set value of cell 1 of row 1 to "Row"
set value of cell 2 of row 1 to "Label"
set value of cell 3 of row 1 to "Amount"
repeat with n from 1 to 300
set value of cell 1 of row (n + 1) to n
set value of cell 2 of row (n + 1) to "DOEROW" & n
set value of cell 3 of row (n + 1) to n * 1.5
end repeat
end tell
end tell
end tell
save d in POSIX file (item 1 of argv)
close d saving no
end tell
end run`;

async function main(): Promise<void> {
  const work = realpathSync(mkdtempSync(path.join(tmpdir(), 'iwork-fixtures-')));
  const made = (name: string) => path.join(work, name);
  try {
    writeWordSource(made('source.docx'));
    osascript(NOTES, made('notes.pages'));
    osascript(LEDGER, made('ledger.numbers'));
    osascript(DECK, made('deck.key'));
    osascript(ROWS, made('rows.numbers'));
    // By bundle id, as the scripts above: the app is "Pages" or "Pages Creator Studio" depending on the Mac (#231).
    execFileSync('open', ['-b', 'com.apple.Pages', made('source.docx')], { stdio: 'inherit' });
    await delay(7000);
    saveFront('Pages', made('agreement.pages'));
    for (const name of ['agreement.pages', 'notes.pages', 'ledger.numbers', 'rows.numbers', 'deck.key']) {
      trim(made(name), path.join(HERE, name));
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
