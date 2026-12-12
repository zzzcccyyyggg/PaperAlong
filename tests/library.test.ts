import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { targetFor, checkCandidate } from '../src/document/model.ts';
import { readReference, makeReference, validateLibrary } from '../src/workspace/references.ts';
import { retrieve } from '../src/workspace/retrieval.ts';
import {
  bibtex,
  detailsFrom,
  ordered,
  nextNumber,
  recordStart,
  referenceText,
  withMarker,
} from '../src/workspace/citations.ts';
import { openSession, saveSession } from '../src/workspace/session.ts';

const flowers = makeReference('journal.pdf', [
  { location: '第 3 页', text: 'Pollinators visit red flowers in June.' },
  { location: '第 4 页', text: 'Trains carry parcels in winter.' },
]);
const plants = makeReference('材料.md', [
  { location: '第 1 段', text: '记录植物生长与昼夜温差。' },
  { location: '第 2 段', text: '水稻田内稻飞虱的季节性迁移。' },
]);
test('automatic retrieval ranks local Chinese and Latin passages, with bounded evidence and no broad leakage', () => {
  const library = [flowers, plants];
  const hits = (q: string, s?: string) => retrieve(library, q, s).map((c) => c.part.location);
  assert.deepEqual(hits('有哪些关于稻飞虱迁移的文献？'), ['第 2 段']);
  assert.deepEqual(hits('哪篇研究支持？', '昼夜温差导致幼苗发育迟缓。'), ['第 1 段']);
  assert.deepEqual(hits('Does the study mention POLLINATORS?'), ['第 3 页']);
  assert.deepEqual(hits('AI'), []);
  assert.deepEqual(hits('修改语法', '昼夜温差导致幼苗发育迟缓。'), []);
  assert.deepEqual(hits('在原意基础上适当扩写，补足推理衔接。', '昼夜温差导致幼苗发育迟缓。'), []);
  assert.deepEqual(hits('请梳理项目中的文献'), ['第 3 页', '第 1 段']);
  assert.equal(
    retrieve(
      [
        makeReference(
          'book',
          Array.from({ length: 7 }, (_, i) => ({ location: String(i), text: 'winter ' + i })),
        ),
      ],
      'winter',
    ).length,
    3,
  );
});

test('assistant only sends previewed local hits, respects manual clips, account binding and persistent opt-out', async () => {
  const session = await openSession('trial.tex', strToU8('植物的生长。'));
  const d = session.discussions;
  d.accountName = '示例';
  d.addReference(plants);
  d.addReference(flowers);
  const draft = d.open();
  draft.update({ input: '哪些研究讨论稻飞虱？' });
  const preview = draft.autoClips();
  assert.equal(preview[0].part, plants.parts[1]);
  const payloads: { title: string; text: string; location: string }[][] = [];
  const send: typeof fetch = async (_url, init) => {
    assert.equal(new Headers(init?.headers).get('X-PaperAlong-User'), encodeURIComponent('示例'));
    payloads.push(JSON.parse(String(init?.body)).references ?? []);
    return Response.json({ answer: '见摘录。' });
  };
  await draft.submit(send);
  assert.equal(draft.data.problem, '');
  assert.deepEqual(
    payloads[0],
    preview.map(({ source, part }) => ({ ...part, title: source.title })),
  );
  assert.deepEqual(draft.data.history[0].sources, ['材料.md · 第 2 段']);
  d.setClips([{ source: flowers, part: flowers.parts[0] }]);
  draft.update({ input: '哪些研究讨论稻飞虱？' });
  assert.equal(draft.autoClips().length, 0);
  await draft.submit(send);
  assert.deepEqual(
    payloads[1].map((r) => r.location),
    ['第 3 页'],
  );
  d.setAutoSearch(false);
  draft.update({ input: '哪些研究讨论稻飞虱？' });
  await draft.submit(send);
  assert.deepEqual(payloads[2], []);
  const bytes = saveSession(session);
  const loaded = await openSession('saved.paperalong', bytes);
  assert.equal(loaded.discussions.accountName, undefined);
  assert.equal(loaded.discussions.autoSearch, false);
  const files = unzipSync(bytes);
  const old = JSON.parse(strFromU8(files['workspace.json']));
  delete old.autoSearch;
  const legacy = await openSession(
    'legacy.paperalong',
    zipSync({ ...files, 'workspace.json': strToU8(JSON.stringify(old)) }, { level: 0 }),
  );
  assert.equal(legacy.discussions.autoSearch, false);
});

test('bibliography imports store one editable citation per record, preserve stable numbers and produce a portable list', async () => {
  const session = await openSession('manuscript.tex', strToU8('上一条[1]。\n含公式 $z=2$ 的正文。'));
  const { book, discussions: d } = session;
  const source = await readReference(
    new File(
      [
        '@article{Li,abstract={' +
          'a'.repeat(2100) +
          '}, title={A {survey}\\n of bees},author={Li},doi={10.1/abc},year=2020, note={private field}}\n'.replace(
            '\\n',
            '\n',
          ) +
          '@book{Zhou, title={第二册}, author={周某}}',
      ],
      'papers.bib',
    ),
  );
  d.addReference(source);
  const index = recordStart(source, 1);
  assert.equal(index, 0);
  const details = detailsFrom(source, index);
  assert.equal(details.title, 'A survey of bees');
  assert.equal(details.year, '2020');
  const entry = { ...details, index, number: nextNumber(d.library, book.blocks) };
  assert.equal(entry.number, 2);
  d.updateCitations(source, [entry]);
  const end = recordStart(source, source.parts.length - 1);
  assert.equal(detailsFrom(source, end).title, '第二册');
  const other = { ...detailsFrom(source, end), number: nextNumber(d.library, book.blocks), index: end };
  d.updateCitations(source, [other, entry]);
  const t = targetFor(book.blocks[1]);
  const candidate = withMarker(t, entry.number);
  assert.equal(candidate, '含公式 ⟦1⟧ 的正文[2]。');
  assert.equal(checkCandidate(t, candidate), undefined);
  book.apply(t, candidate);
  const saved = await openSession('saved.paperalong', saveSession(session));
  const entries = ordered(saved.discussions.library).map(({ entry }) => entry);
  assert.deepEqual(entries, [entry, other]);
  assert.equal(saved.discussions.autoSearch, true);
  assert.match(strFromU8(saved.book.export()), /正文\[2\]。/);
  assert.equal(referenceText(entries[1]), '[3] 周某. 第二册');
  const bib = bibtex(entries);
  assert.match(bib, /@misc\{pa2,/);
  assert.doesNotMatch(bib, /private field|aaaaaa/);
  assert.match(bibtex([{ ...entry, title: '10% & A_B' }]), /10\\% \\& A\\_B/);
  assert.throws(() =>
    validateLibrary([{ ...source, citations: [entry, { ...other, number: entry.number }] }]),
  );
  assert.throws(() => d.updateCitations(source, [{ ...entry, title: 'bad\nentry' }]));
  assert.throws(() => d.updateCitations(source, [{ ...entry, index: 999 }]));
  assert.deepEqual(source.citations, [other, entry]);
});

test('RIS metadata and manually recorded sources support bibliographic edits', async () => {
  const source = await readReference(
    new File(
      [
        'TY  - JOUR\nAU  - Smith, John\nAU  - Doe, Anna\nTI  - Title\nPY  - 2024/01\nDO  - https://doi.org/10.1/xyz\nER  -\n',
      ],
      'library.ris',
    ),
  );
  const data = detailsFrom(source);
  assert.deepEqual(data, {
    title: 'Title',
    author: 'Smith, John and Doe, Anna',
    publication: '',
    year: '2024',
    doi: '10.1/xyz',
  });
  const { discussions: d } = await openSession('manual.tex', strToU8('一段。'));
  const entry = { ...data, index: 0, number: 1 };
  const manual = {
    title: '手录条目 1',
    manual: true,
    parts: [{ text: referenceText(entry), location: '书目信息' }],
    citations: [entry],
  };
  d.addReference(manual);
  d.updateCitations(manual, [{ ...entry, title: 'Updated' }]);
  assert.match(manual.parts[0].text, /Updated/);
});

test('explicit model search sends only the current question and selection, and confirms within the same project and room', async () => {
  const session = await openSession('check.tex', strToU8('传粉过程。'));
  const d = session.discussions;
  d.accountName = 'alice';
  d.addReference(flowers);
  d.addReference(plants);
  const draft = d.open(targetFor(session.book.blocks[0]));
  draft.update({
    input: '有哪些观察记录？',
    proposal: '未发送草稿',
    history: [{ question: '以前的问题', answer: '以前的回答', mode: 'discuss' }],
  });
  const keyword: typeof fetch = async (url, init) => {
    assert.equal(url, '/api/research');
    assert.equal(new Headers(init?.headers).get('X-PaperAlong-User'), 'alice');
    assert.deepEqual(JSON.parse(String(init?.body)), {
      mode: 'discuss',
      text: '传粉过程。',
      instruction: '有哪些观察记录？',
      previous: '',
      history: [],
    });
    return Response.json({ query: 'pollinators 传粉' });
  };
  const task = new AbortController();
  const result = await draft.research(task.signal, keyword);
  assert.equal(result.query, 'pollinators 传粉');
  assert.deepEqual(
    result.clips.map((c) => c.part.location),
    ['第 3 页'],
  );
  assert.equal(d.current.clips.length, 0);
  assert.equal(draft.data.history.length, 1);
  result.attach();
  assert.equal(d.current.clips.length, 1);
  await draft.submit(async (_url, init) => {
    assert.deepEqual(JSON.parse(String(init?.body)).references, [
      { title: 'journal.pdf', ...flowers.parts[0] },
    ]);
    return Response.json({ answer: '根据第 3 页' });
  });
  assert.equal(draft.data.problem, '');
  assert.equal(d.current.clips.length, 0);
  assert.throws(() => result.attach(), /变化/);
  draft.update({ input: '有哪些观察记录？' });
  const second = await draft.research(task.signal, keyword);
  d.create();
  assert.throws(() => second.attach(), /变化/);
  assert.equal(d.current.clips.length, 0);
  d.select(d.rooms[0]);
  const waiting = Promise.withResolvers<Response>();
  const attempt = draft.research(task.signal, async () => waiting.promise);
  d.removeReference(flowers);
  waiting.resolve(Response.json({ query: 'pollinators' }));
  await assert.rejects(attempt, /变化/);
  task.abort();
  await assert.rejects(draft.research(task.signal, keyword), { name: 'AbortError' });
  assert.equal(d.current.clips.length, 0);
});
