import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strToU8, strFromU8, unzipSync, zipSync } from 'fflate';
import { checkCandidate, targetFor } from '../src/document/model.ts';
import { replaceSelection } from '../src/document/passage.ts';
import { openSession, saveSession } from '../src/workspace/session.ts';
import { makeReference, readReference } from '../src/workspace/references.ts';
import { modelMessages } from '../server/assist.mjs';

const setup = () => openSession('讨论.tex', strToU8('第一段讨论原理。\n第二段附有数据。'));
const answer = (answer: string) => Response.json({ answer });

test('normalize spacing in editable proposals without altering the transcript or bypassing guards', async () => {
  const session = await setup();
  const target = targetFor(session.book.blocks[0]);
  const chat = session.discussions.open(target);
  chat.update({ input: '改写' });
  const raw = '新句\t说明。\r\n\r\n结论。\v小结。';
  await chat.submit(async () => answer(raw));
  assert.equal(chat.data.history[0].answer, raw);
  assert.equal(chat.data.proposal, '新句  说明。\n\n结论。\n小结。');
  const copy = await openSession('论文.paperalong', saveSession(session));
  const draft = copy.discussions.records[0];
  assert.equal(draft.data.history[0].answer, raw);
  replaceSelection(copy.book, targetFor(copy.book.blocks[0]), draft.data.proposal);
  assert.deepEqual(
    copy.book.blocks.map((b) => b.text),
    ['新句  说明。', '', '结论。', '小结。', '第二段附有数据。'],
  );
  chat.update({ proposal: 'x'.repeat(11999) + '\t' });
  assert.equal(chat.data.proposal.length, 12000);
  chat.update({ proposal: '不合法\t⟦1⟧' });
  assert.ok(checkCandidate(target, chat.data.proposal));
});

test('one room across selections, separate rooms on the same selection, and a bounded history', async () => {
  const session = await setup();
  const { book, discussions: d } = session;
  const [one, two] = book.blocks.map((b) => targetFor(b));
  const first = d.current;
  d.rename(first, '论证');
  for (let i = 0; i < 6; i++) {
    const chat = d.open(i % 2 ? two : one);
    chat.update({ input: '要求' + i });
    await chat.submit(async (_url, init) => {
      const p = JSON.parse(String(init?.body));
      assert.equal(p.history.length, Math.min(i, 4));
      assert.equal(p.history.at(-1)?.answer, i ? '回答' + (i - 1) : undefined);
      assert.equal(p.previous, i < 2 ? '' : '回答' + (i - 2));
      assert.equal(p.text, i % 2 ? two.original : one.original);
      return answer('回答' + i);
    });
    assert.equal(chat.data.problem, '');
  }
  const second = d.create('审稿人');
  const review = d.open(one);
  review.update({ input: '另一个思路' });
  await review.submit(async (_url, init) => {
    const p = JSON.parse(String(init?.body));
    assert.deepEqual(p.history, []);
    assert.equal(p.previous, '');
    return answer('备选方案');
  });
  assert.equal(review.data.proposal, '备选方案');
  d.select(first);
  assert.equal(d.find(one)?.data.proposal, '回答4');
  assert.deepEqual(
    d.timeline().map((m) => m.turn.question),
    Array.from({ length: 6 }, (_, i) => '要求' + i),
  );
  book.apply(one, '回答4');
  d.changed(book.lastEdit!, true);
  const updated = targetFor(book.blocks[0]);
  assert.equal(d.find(updated)?.data.history.length, 3);
  d.select(second);
  assert.equal(d.find(updated), undefined);
  assert.throws(() => book.apply(review.target!, review.data.proposal), /变化/);
  const restored = await openSession('重开.paperalong', saveSession(session));
  const r = restored.discussions;
  assert.equal(r.current.name, '审稿人');
  assert.equal(r.timeline().length, 1);
  assert.equal(r.find(targetFor(restored.book.blocks[0])), undefined);
  r.select(r.rooms[0]);
  assert.deepEqual(
    r.timeline().map((m) => m.turn.answer),
    Array.from({ length: 6 }, (_, i) => '回答' + i),
  );
});

test('out-of-order replies return to their originating passage and deleted rooms stay deleted', async () => {
  const { book, discussions: d } = await setup();
  const original = d.current;
  const a = d.open(targetFor(book.blocks[0]));
  const b = d.open(targetFor(book.blocks[1]));
  const late = Promise.withResolvers<Response>();
  a.update({ input: '第一问' });
  const pending = a.submit(async () => late.promise);
  b.update({ input: '第二问' });
  await b.submit(async () => answer('第二答'));
  const other = d.create();
  late.resolve(answer('第一答'));
  await pending;
  assert.equal(d.timeline().length, 0);
  assert.deepEqual(
    d.timeline(original).map((t) => t.turn.answer),
    ['第一答', '第二答'],
  );
  const idle = d.open();
  const deleted = Promise.withResolvers<Response>();
  idle.update({ input: '已删除' });
  const request = idle.submit(async () => deleted.promise);
  d.removeRoom(other);
  deleted.resolve(answer('忽略'));
  await request;
  assert.equal(d.records.length, 2);
  assert.equal(d.current, original);
  d.removeRoom(original);
  assert.equal(d.rooms.length, 1);
  assert.equal(d.records.length, 0);
});

test('extract bibliography metadata without local paths, decode DOCX and handle long Unicode passages', async () => {
  const bib = await readReference(
    new File(
      [
        `@article{Wang2025,
    title = {An {AI} survey, part 1},
    file = {/Users/me/privacy.pdf},
    author = "Wang, A.",
    year = 2025,
    note = {private notes},
    doi = {10.0000/test}
  }
  @book{Lee, title={示例书名}}`,
      ],
      'papers.bib',
    ),
  );
  assert.deepEqual(
    bib.parts.map((p) => p.location),
    ['Wang2025', 'Lee'],
  );
  assert.match(bib.parts[0].text, /An \{AI\} survey, part 1/);
  assert.match(bib.parts[0].text, /Wang, A\./);
  assert.doesNotMatch(JSON.stringify(bib), /Users|private/);
  const ris = await readReference(
    new File(
      [
        'TY  - JOUR\r\nTI  - A paper\r\nAU  - Li\r\nL1  - file://private\r\nER  -\r\nTY  - BOOK\r\nT1  - B\r\nER  -',
      ],
      'papers.ris',
    ),
  );
  assert.equal(ris.parts.length, 2);
  assert.doesNotMatch(JSON.stringify(ris), /private/);
  const word = await readReference(
    new File([new Uint8Array(readFileSync('public/canopy.docx'))], '研究.docx'),
  );
  assert.ok(word.parts.some((part) => part.text.includes('12 条城市街道')));
  const long = '测'.repeat(1599) + '🌳' + '量'.repeat(3000);
  const md = await readReference(new File([long], '长文.md'));
  assert.equal(md.parts.map((p) => p.text).join(''), long);
  assert.ok(md.parts.every((p) => p.text.length <= 1600 && p.text.isWellFormed()));
  await assert.rejects(readReference(new File(['  '], '空.txt')), /没有可提取/);
  await assert.rejects(readReference(new File([new Uint8Array([255])], 'bad.md')), /UTF-8/);
});

test('free questions, one-time attachments, isolated rooms, no reference bytes in the manuscript', async () => {
  const session = await setup();
  const d = session.discussions;
  const first = d.current;
  const source = await readReference(new File(['文献证据\n\n未选片段'], '研究.txt'));
  d.addReference(source);
  assert.throws(() => d.addReference(source), /同名/);
  const clip = { source, part: source.parts[0] };
  d.setClips([clip]);
  const chat = d.open();
  chat.update({ input: '有何局限？' });
  assert.equal(chat.data.mode, 'discuss');
  const payloads: string[] = [];
  const send: typeof fetch = async (_url, init) => {
    payloads.push(String(init?.body));
    return answer('证据有限。');
  };
  const second = d.create();
  assert.equal(second.clips.length, 0);
  await chat.submit(send);
  assert.equal(first.clips.length, 0);
  d.select(first);
  chat.update({ input: '继续讨论' });
  await chat.submit(send);
  assert.equal(JSON.parse(payloads[0]).text, '');
  assert.match(payloads[0], /文献证据/);
  assert.doesNotMatch(payloads[0], /未选片段/);
  assert.doesNotMatch(payloads[1], /文献证据|未选片段|研究.txt/);
  d.setClips([clip]);
  const loaded = await openSession('工作稿.paperalong', saveSession(session));
  assert.equal(loaded.discussions.library[0].parts.length, 2);
  assert.equal(loaded.discussions.current.clips.length, 0);
  assert.equal(loaded.discussions.find()?.data.history[0].sources?.[0], '研究.txt · 第 1 段');
  assert.doesNotMatch(strFromU8(loaded.book.export()), /文献|研究.txt|局限/);
  d.select(second);
  d.setClips([clip]);
  d.removeReference(source);
  assert.equal(first.clips.length + second.clips.length, 0);
});

test('server forwards only named text excerpts and never revises an empty selection', () => {
  const ref = { title: '研究.pdf', location: '第 4 页', text: '限定范围', secret: 'never-send' };
  const base = {
    mode: 'discuss',
    text: '',
    instruction: '讨论',
    previous: '',
    history: [],
    references: [ref],
  };
  const messages = modelMessages(base);
  const data = JSON.parse(messages.at(-1)!.content);
  assert.deepEqual(data.文献摘录, [{ 文件名: '研究.pdf', 位置: '第 4 页', 摘录: '限定范围' }]);
  assert.doesNotMatch(JSON.stringify(messages), /never-send/);
  for (const references of [
    null,
    {},
    [null],
    [{ ...ref, text: 'a'.repeat(1601) }],
    [{ ...ref, location: '' }],
    Array(4).fill(ref),
  ]) {
    assert.throws(() => modelMessages({ ...base, references }));
  }
  assert.throws(() => modelMessages({ ...base, mode: 'revise' }));
});

test('legacy passage histories stay separate, and invalid rooms or references are rejected', async () => {
  const session = await setup();
  const { book, discussions: d } = session;
  session.selection = targetFor(book.blocks[0]);
  for (const b of book.blocks) {
    const entry = d.open(targetFor(b));
    entry.update({ input: '问' + b.text });
    await entry.submit(async () => answer(b.text + '回答'));
  }
  const files = unzipSync(saveSession(session));
  const manifest = JSON.parse(strFromU8(files['workspace.json']));
  const load = (data: unknown) =>
    openSession(
      '导入.paperalong',
      zipSync({ ...files, 'workspace.json': strToU8(JSON.stringify(data)) }, { level: 0 }),
    );
  const restored = await load({
    ...manifest,
    version: 1,
    rooms: undefined,
    activeRoom: undefined,
    library: undefined,
  });
  assert.equal(restored.discussions.rooms.length, 2);
  assert.equal(restored.discussions.timeline().length, 1);
  assert.equal(
    restored.discussions.find(restored.selection)?.data.history[0].question,
    '问第一段讨论原理。',
  );
  for (const invalid of [
    { ...manifest, activeRoom: 12 },
    { ...manifest, rooms: [] },
    { ...manifest, chats: [{ ...manifest.chats[0], room: -1 }] },
    { ...manifest, chats: [manifest.chats[0], manifest.chats[0]] },
    { ...manifest, library: [{ title: '超限', parts: [{ text: 'x'.repeat(1601), location: 'p1' }] }] },
    {
      ...manifest,
      library: [
        makeReference('a', [{ text: 'a', location: 'p1' }]),
        makeReference('a', [{ text: 'b', location: 'p1' }]),
      ],
    },
  ])
    await assert.rejects(load(invalid), /工作稿/);
});

test('one-time excerpts cannot leak into a second request while the first is pending', async () => {
  const { book, discussions: d } = await setup();
  const source = makeReference('source.txt', [{ location: 'section', text: 'excerpt' }]);
  d.addReference(source);
  const clip = { source, part: source.parts[0] };
  d.setClips([clip]);
  const a = d.open(),
    b = d.open(targetFor(book.blocks[0]));
  a.update({ input: '第一问' });
  b.update({ input: '第二问' });
  const late = Promise.withResolvers<Response>();
  const pending = a.submit(async () => late.promise);
  let body = '';
  await b.submit(async (_url, init) => {
    body = String(init?.body);
    return answer('新版本');
  });
  assert.doesNotMatch(body, /excerpt|source\.txt/);
  d.setClips([clip]);
  late.resolve(answer('第一答'));
  await pending;
  assert.equal(d.current.clips.length, 1);
});
