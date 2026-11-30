import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { reidentifyFile } from './reidentify';

// Made-up names only.
const key = {
  app: 'aisa-data-anonymizer' as const,
  version: 1 as const,
  createdAt: '',
  sourceFile: 'roster.csv',
  columns: [{ header: 'Student Name', prefix: 'STU', count: 3 }],
  tokens: { 'STU-001': 'Ahmed Al Mansouri', 'STU-002': 'Sara & "Sasa" <Khan>', 'STU-010': 'Lina Haddad' },
};

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (t: string, bold = false) =>
  `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const para = (...runs: string[]) => `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>${runs.join('')}</w:p>`;

async function makeDocx(body: string, extra: Record<string, string> = {}): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}</w:body></w:document>`);
  for (const [name, xml] of Object.entries(extra)) zip.file(name, xml);
  return zip.generateAsync({ type: 'arraybuffer' });
}

async function open(data: BlobPart) {
  const zip = await JSZip.loadAsync(data as ArrayBuffer);
  return (name: string) => zip.file(name)!.async('string');
}

describe('re-identify a Word document', () => {
  it('restores codes in paragraphs, tables, text boxes, headers and charts, keeping the formatting', async () => {
    const body =
      para(run('Report for '), run('STU-001', true), run(': on track.')) +
      // Word split the code across three runs (spell check, an edit).
      para(run('STU'), run('-0'), run('02 needs help; see also stu_010.')) +
      `<w:tbl><w:tr><w:tc>${para(run('STU-010'))}</w:tc><w:tc>${para(run('High'))}</w:tc></w:tr></w:tbl>` +
      // A text box: a paragraph inside a paragraph.
      `<w:p>${run('Before ')}<w:r><w:pict><w:txbxContent>${para(run('STU-002 in a box'))}</w:txbxContent></w:pict></w:r>${run(' after.')}</w:p>` +
      // Codes never run across a tab, and invented codes are reported, not changed.
      para(run('STU'), '<w:r><w:tab/></w:r>', run('001 and STU-999.')) +
      `<w:p><w:del><w:r><w:delText>STU-001</w:delText></w:r></w:del></w:p>`;
    const buffer = await makeDocx(body, {
      'word/header1.xml': `<w:hdr ${W}>${para(run('Notes on STU-001'))}</w:hdr>`,
      'word/charts/chart1.xml': '<c:chartSpace xmlns:c="c" xmlns:a="a"><c:pt><c:v>STU-002</c:v></c:pt><a:t>STU-010</a:t></c:chartSpace>',
      'docProps/core.xml': '<cp:coreProperties xmlns:cp="cp" xmlns:dc="dc"><dc:title>About STU-001</dc:title></cp:coreProperties>',
      'word/media/image1.png': 'not really an image',
    });

    const out = await reidentifyFile('Class report.docx', buffer, key);
    expect(out.fileName).toBe('Class report-reidentified.docx');
    expect(out.mimeType).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(out.previewText).toBe(
      [
        'Report for Ahmed Al Mansouri: on track.',
        'Sara & "Sasa" <Khan> needs help; see also Lina Haddad.',
        'Lina Haddad',
        'High',
        'Before ',
        'Sara & "Sasa" <Khan> in a box',
        ' after.',
        'STU\t001 and STU-999.',
      ].join('\n'),
    );
    expect([...out.stats.unknown]).toEqual(['STU-999']);

    const read = await open(out.data);
    const doc = await read('word/document.xml');
    // The name takes the place of the code in its own run, so it keeps that run's bold.
    expect(doc).toContain('<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Ahmed Al Mansouri</w:t>');
    // The split code: the name goes where the code started, and the rest is removed from the runs after it.
    expect(doc).toContain(
      '<w:t xml:space="preserve">Sara &amp; "Sasa" &lt;Khan&gt;</w:t></w:r><w:r><w:t xml:space="preserve"></w:t></w:r><w:r><w:t xml:space="preserve"> needs help',
    );
    expect(doc).toContain('<w:delText>STU-001</w:delText>');
    expect(doc).not.toMatch(/STU-0(01|02|10)(?!<\/w:delText>)/);
    expect(await read('word/header1.xml')).toContain('Notes on Ahmed Al Mansouri');
    expect(await read('word/charts/chart1.xml')).toContain('<c:v>Sara &amp; "Sasa" &lt;Khan&gt;</c:v></c:pt><a:t>Lina Haddad</a:t>');
    expect(await read('docProps/core.xml')).toContain('<dc:title>About Ahmed Al Mansouri</dc:title>');
    expect(await read('word/media/image1.png')).toBe('not really an image');
  });

  it('says so when the file is not a Word document', async () => {
    await expect(reidentifyFile('notes.docx', new TextEncoder().encode('hello').buffer as ArrayBuffer, key)).rejects.toMatchObject({
      code: 'invalidDocx',
    });
    const zip = new JSZip();
    zip.file('xl/workbook.xml', '<workbook/>');
    const notWord = await zip.generateAsync({ type: 'arraybuffer' });
    await expect(reidentifyFile('notes.docx', notWord, key)).rejects.toMatchObject({ code: 'notDocx' });
  });
});

describe('re-identify several files at once', () => {
  it('re-identifies each file with the same key, keeps going past a bad file, and zips the results', async () => {
    const { reidentifyBatch, zipBatch } = await import('./batch');
    const files = [
      { name: 'Student 1.docx', buffer: () => makeDocx(para(run('Report for STU-001.'))) },
      { name: 'Student 2.docx', buffer: () => makeDocx(para(run('Report for STU-010 (and STU-777).'))) },
      { name: 'broken.docx', buffer: async () => new TextEncoder().encode('hello').buffer as ArrayBuffer },
      { name: 'Student 1.docx', buffer: () => makeDocx(para(run('Again STU-001.'))) },
      { name: 'summary.csv', buffer: async () => new TextEncoder().encode('Student,Risk\r\nSTU-002,Low\r\n').buffer as ArrayBuffer },
    ];
    const progress: string[] = [];
    const out = await reidentifyBatch(files, key, (done, total) => progress.push(`${done}/${total}`));
    expect(progress).toEqual(['1/5', '2/5', '3/5', '4/5', '5/5']);
    expect(out.items.map((i) => i.result?.stats.replaced ?? (i.error as { code: string }).code)).toEqual([1, 1, 'invalidDocx', 1, 1]);
    expect(out.stats.replaced).toBe(4);
    expect(out.stats.restored.size).toBe(3);
    expect([...out.stats.unknown]).toEqual(['STU-777']);

    const zip = await JSZip.loadAsync(await zipBatch(out.items));
    expect(Object.keys(zip.files).sort()).toEqual([
      'Student 1-reidentified (2).docx',
      'Student 1-reidentified.docx',
      'Student 2-reidentified.docx',
      'summary-reidentified.csv',
    ]);
    const inner = await JSZip.loadAsync(await zip.file('Student 1-reidentified (2).docx')!.async('arraybuffer'));
    expect(await inner.file('word/document.xml')!.async('string')).toContain('Again Ahmed Al Mansouri.');
    expect(await zip.file('summary-reidentified.csv')!.async('string')).toContain('"Sara & ""Sasa"" <Khan>",Low');
  });
});

describe('the re-identified file’s name', () => {
  it('turns codes in the file name into the names, without counting them', async () => {
    const { reidentifiedName } = await import('./reidentify');
    expect(reidentifiedName('STU-001 learning profile', key)).toBe('Ahmed Al Mansouri learning profile');
    expect(reidentifiedName('stu_010', key)).toBe('Lina Haddad');
    // Characters a file name cannot hold are dropped.
    expect(reidentifiedName('Report STU-002', key)).toBe('Report Sara & Sasa Khan');
    expect(reidentifiedName('Class report', key)).toBe('Class report-reidentified');
    expect(reidentifiedName('STU-999 report', key)).toBe('STU-999 report-reidentified');

    const out = await reidentifyFile('STU-010.docx', await makeDocx(para(run('STU-010 is ahead.'))), key);
    expect(out.fileName).toBe('Lina Haddad.docx');
    expect(out.stats.replaced).toBe(1);
  });

  it('numbers two files that end up with the same name in the zip', async () => {
    const { reidentifyBatch, zipBatch } = await import('./batch');
    const doc = () => makeDocx(para(run('STU-001.')));
    const out = await reidentifyBatch(
      [
        { name: 'STU-001.docx', buffer: doc },
        { name: 'stu-001.docx', buffer: doc },
      ],
      key,
    );
    const zip = await JSZip.loadAsync(await zipBatch(out.items));
    expect(Object.keys(zip.files).sort()).toEqual(['Ahmed Al Mansouri (2).docx', 'Ahmed Al Mansouri.docx']);
  });
});
