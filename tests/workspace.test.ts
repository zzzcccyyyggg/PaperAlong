import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strToU8, strFromU8, unzipSync, zipSync } from 'fflate';
import { targetFor, displayText } from '../src/document/model.ts';
import { openSession, saveSession } from '../src/workspace/session.ts';

const setup = () => openSession('文章.tex', strToU8('夏季。夏季。夏季。\n数据 $x$ 参见 \\cite{one}。'));
const reply = (answer: string) => Response.json({ answer });

test('edits, undo and redo retain a subrange and shift unaffected threads in both directions', async () => {
  const { book, discussions } = await setup();
  const b = book.blocks[0];
  const saved = discussions.open(targetFor(b, 6, 8));
  saved.update({ input: '讨论第三处' });
  const revised = discussions.open(targetFor(b, 3, 5));
  revised.update({
    proposal: '这个夏季',
    history: [{ question: '扩写', answer: '这个夏季', mode: 'revise' }],
  });
  book.apply(revised.target!, revised.data.proposal);
  discussions.changed(book.lastEdit!, true);
  assert.equal(book.blocks[0].text, '夏季。这个夏季。夏季。');
  assert.equal(revised.target!.original, '这个夏季');
  assert.equal(revised.data.proposal, '');
  assert.equal(revised.data.history.length, 1);
  assert.equal(discussions.find(targetFor(book.blocks[0], 8, 10)), saved);
  assert.equal(discussions.find(targetFor(book.blocks[0], 0, 2)), undefined);
  book.undo();
  discussions.changed(book.lastEdit!);
  assert.equal(book.lastEdit!.after.original, '夏季');
  assert.equal(saved.target!.start, 6);
  book.redo();
  discussions.changed(book.lastEdit!);
  assert.equal(book.lastEdit!.after.original, '这个夏季');
  assert.equal(saved.target!.start, 8);
});

test('switching selection keeps an in-flight response on its source without sending other text', async () => {
  const { book, discussions } = await setup();
  const one = discussions.open(targetFor(book.blocks[0]));
  one.update({ input: '改写' });
  const response = Promise.withResolvers<Response>();
  const sent = one.submit(async (_url, init) => {
    assert.ok(!String(init!.body).includes('cite'));
    return response.promise;
  });
  const other = discussions.open(targetFor(book.blocks[1]));
  other.update({ input: '暂存问题' });
  response.resolve(reply('建议'));
  await sent;
  assert.equal(one.data.proposal, '建议');
  assert.equal(other.data.input, '暂存问题');
  assert.equal(other.data.proposal, '');
  assert.equal(discussions.records.length, 2);
  assert.equal(book.dirty, false);
});

test('editing over an in-flight request prevents late writes and preserves a read-only archive', async () => {
  const session = await setup();
  const { book, discussions } = session;
  const before = targetFor(book.blocks[0], 0, 2);
  const one = discussions.open(before);
  one.update({ input: '改写' });
  const response = Promise.withResolvers<Response>();
  const sent = one.submit(async () => response.promise);
  book.apply(before, '冬季');
  discussions.changed(book.lastEdit!);
  response.resolve(reply('过期回答'));
  await sent;
  assert.equal(one.data.busy, false);
  assert.equal(one.data.proposal, '');
  assert.equal(one.data.input, '改写');
  assert.equal(discussions.find(targetFor(book.blocks[0], 0, 2)), undefined);
  const loaded = await openSession('重开.paperalong', saveSession(session));
  const archived = loaded.discussions.records[0];
  assert.notEqual(archived.target!.block, loaded.book.blocks[0]);
  assert.throws(() => loaded.book.apply(archived.target!, '过期建议'));
  assert.equal(loaded.book.blocks[0].text, '冬季。夏季。夏季。');
});

test('restoring one paragraph is undoable without changing a second paragraph', async () => {
  const { book } = await setup();
  book.apply(targetFor(book.blocks[0], 3, 5), '冬季');
  book.apply(targetFor(book.blocks[1], 0, 2), '另一组数据');
  book.restore(book.blocks[0]);
  assert.equal(book.blocks[0].text, '夏季。夏季。夏季。');
  assert.match(book.blocks[1].text, /另一组数据/);
  book.undo();
  assert.match(book.blocks[0].text, /冬季/);
  book.redo();
  assert.ok(!book.blocks[0].text.includes('冬季'));
  assert.match(book.blocks[1].text, /另一组数据/);
  book.restore(book.blocks[1]);
  assert.equal(book.dirty, false);
});

test('TeX workspace round trip preserves selection, notes, live candidates, reading position and original source', async () => {
  const session = await setup();
  const { book, discussions } = session;
  const original = book.export();
  book.apply(targetFor(book.blocks[1], 0, 2), '实验数据');
  const selection = targetFor(book.blocks[1]);
  session.selection = selection;
  session.place = { index: 1, fraction: 0.5 };
  session.notes = [
    { id: selection.block.id, quote: displayText(selection), target: selection, body: '我的私人笔记' },
  ];
  discussions
    .open(selection)
    .update({
      history: [{ question: '检查', answer: '请检查这些数字', mode: 'discuss' }],
      proposal: '改后 ⟦1⟧ 参见 ⟦2⟧。',
      input: '我的新要求',
    });
  const saved = saveSession(session);
  const parts = unzipSync(saved);
  assert.deepEqual(parts['source.tex'], original);
  const loaded = await openSession('进度.paperalong', saved);
  assert.equal(loaded.book.canUndo, false);
  assert.equal(loaded.book.dirty, false);
  assert.deepEqual(loaded.place, session.place);
  assert.equal(loaded.selection!.block, loaded.book.blocks[1]);
  assert.equal(loaded.notes[0].target.block, loaded.book.blocks[1]);
  assert.equal(loaded.notes[0].body, '我的私人笔记');
  const discussion = loaded.discussions.find(loaded.selection)!;
  assert.equal(discussion.data.input, '我的新要求');
  assert.equal(discussion.data.history[0].answer, '请检查这些数字');
  loaded.book.apply(loaded.selection!, discussion.data.proposal);
  assert.equal(strFromU8(loaded.book.export()), '夏季。夏季。夏季。\n改后 $x$ 参见 \\cite{one}。');
  loaded.book.restore(loaded.book.blocks[1]);
  assert.deepEqual(loaded.book.export(), original);
});

test('Word workspace still produces native revisions against the original without leaking notes', async () => {
  const bytes = new Uint8Array(readFileSync('public/canopy.docx'));
  const session = await openSession('树荫.docx', bytes);
  session.book.apply(targetFor(session.book.blocks[4]), '步行的舒适程度与绿荫相关。');
  const t = targetFor(session.book.blocks[4]);
  session.notes.push({ id: t.block.id, target: t, quote: t.original, body: '私密材料' });
  session.discussions.open(t).update({ input: '私密讨论' });
  const saved = await openSession('草稿.paperalong', saveSession(session));
  assert.equal(saved.notes[0].body, '私密材料');
  const files = unzipSync(saved.book.export(true));
  const xml = strFromU8(files['word/document.xml']);
  assert.match(xml, /w:delText/);
  assert.match(xml, /w:ins /);
  assert.doesNotMatch(xml, /私密/);
  assert.equal(saved.discussions.records.length, 1);
  saved.book.restore(saved.book.blocks[4]);
  assert.deepEqual(saved.book.export(), bytes);
});

test('mismatched originals, malformed anchors, extra files and compressed archives fail closed', async () => {
  const s = await setup();
  s.book.apply(targetFor(s.book.blocks[1], 0, 2), '修改');
  s.selection = targetFor(s.book.blocks[1]);
  const entries = unzipSync(saveSession(s));
  const data = JSON.parse(strFromU8(entries['workspace.json']));
  const invalid = [
    { ...data, version: 100 },
    { ...data, name: '../other.tex' },
    { ...data, edits: [{ ...data.edits[0], after: '丢失公式' }] },
    { ...data, selection: { ...data.selection, start: -1 } },
    { ...data, selection: { ...data.selection, quote: '冒用' } },
    { ...data, place: { index: 0, fraction: 2 } },
  ];
  for (const item of invalid) {
    const bytes = zipSync({ ...entries, 'workspace.json': strToU8(JSON.stringify(item)) }, { level: 0 });
    await assert.rejects(openSession('bad.paperalong', bytes), /工作稿/);
  }
  for (const bytes of [
    zipSync(entries),
    zipSync({ ...entries, extra: strToU8('extra') }, { level: 0 }),
    zipSync({ ...entries, 'source.tex': strToU8('替换') }, { level: 0 }),
    strToU8('bad'),
  ]) {
    await assert.rejects(openSession('bad.paperalong', bytes), /工作稿/);
  }
});

test('context is bounded, excludes protected objects and is attached only on request', async () => {
  const { surrounding } = await import('../src/document/context.ts');
  const { book, discussions } = await openSession(
    'article.tex',
    strToU8('甲'.repeat(700) + '\\cite{hidden}\n之前，改这里。然后继续。\n后续 $x^2$。'),
  );
  const picked = targetFor(book.blocks[1], 3, 6);
  const context = surrounding(book.blocks, picked)!;
  assert.equal(context.before.length, 600);
  assert.equal(context.after, '。然后继续。\n后续 〔受保护内容〕。');
  assert.doesNotMatch(JSON.stringify(context), /hidden|x\^|改这里/);
  const chat = discussions.open(picked);
  const payloads: string[] = [];
  const send: typeof fetch = async (_url, init) => {
    payloads.push(String(init?.body));
    return Response.json({ answer: '新版本' });
  };
  chat.update({ input: '请润色' });
  await chat.submit(send, context);
  chat.update({ input: '更短' });
  await chat.submit(send);
  assert.deepEqual(JSON.parse(payloads[0]).context, context);
  assert.doesNotMatch(payloads[1], /context|之前|后续/);
});

test('number warning compares digits, scientific notation, signs, percentages and bounds outside placeholders', async () => {
  const { numberChange } = await import('../src/document/context.ts');
  assert.equal(
    numberChange('共 12 人，p < 0.05，增长 8 %，见 ⟦1⟧', '１２ 人，p<0.05，增长8%，见 ⟦1⟧'),
    undefined,
  );
  assert.equal(numberChange('−1.2E-4', '-1.2E-4'), undefined);
  assert.deepEqual(numberChange('⟦1⟧，p<0.05，-2.1%', '⟦1⟧，p>0.05，2.1%'), {
    before: ['<0.05', '-2.1%'],
    after: ['>0.05', '2.1%'],
  });
  assert.deepEqual(numberChange('共 21 人', '多名参与者'), { before: ['21'], after: [] });
});
