# PaperAlong · 同砚

[简体中文](README.md) · [Compatibility notes](docs/compatibility.md) · [Contributing](CONTRIBUTING.md)

Read an academic paper, ask a question about a sentence, and choose which edits to keep. PaperAlong runs on desktop and mobile browsers. The 0.4.0 preview has a Simplified Chinese interface and supports DOCX and single UTF-8 LaTeX files.

![Desktop workspace with an outline, manuscript and a proposed edit](docs/desktop.png)

## Run locally

Use Node.js 22.x from 22.22, or 24.15 and later. Node 24 is recommended.

~~~sh
git clone https://github.com/zzzcccyyyggg/PaperAlong.git
cd PaperAlong
npm ci
npm run build
npm start
~~~

Open [the local workspace](http://127.0.0.1:4173). The server listens on loopback. Set `PORT` to change the port. The example manuscript uses simulated data. The first suggestion is a labeled, predefined example and works without a model.

1. Click a paragraph or select text within it. Choose **编辑** to edit directly or **手写建议** to draft a change and inspect the diff.
2. In the example, try **逐处选择** to keep only part of the suggestion. **应用修改** applies your choice. Undo and redo work at the manuscript level.
3. Select **导出副本** to download a copy. For DOCX you can choose a copy with native Word revisions. Private notes are available as a separate text download.

For an offline edition, run `npm run portable` after installing dependencies. Open `portable/PaperAlong.html` in a browser. The file includes the sample, document engine, math fonts and notices. It disables remote model requests.

## Write on a phone

<p align="center">
  <img src="docs/phone-writing.png" width="31%" alt="Focus editor and local undo">
  <img src="docs/phone-compare.png" width="31%" alt="Compare before applying the edit">
  <img src="docs/phone-handoff.png" width="31%" alt="Review the draft before sending it to the assistant">
</p>

1. Select a passage and tap **编辑**. Use the arrow buttons to undo or redo typing, insert paired punctuation, and restore missing placeholders at the cursor. Tap **对照** to compare both versions.
2. Move to the previous or next editable paragraph, or between cells in a table. Leaving the editor with **收起** or moving on retains unfinished text and the cursor in this tab. Resume with **草稿** or **续写**.
3. Tap **应用修改** to commit one edit or **应用并继续** to commit and advance. Each applied edit has its own undo step. Text containing line breaks or incomplete placeholders can be kept as a draft.
4. **交给 AI** previews your draft in the active conversation. Only the send button starts a request. The draft replaces the candidate for that message. Returning to writing, changing conversations or closing the assistant clears the attachment.
5. Save a private workspace before closing or refreshing the page. Workspaces with writing drafts require version 0.4.0 or later. Open **记录 → 草稿** to review archived drafts if the source wording has changed.

On desktop, use the focus editor button or `Shift + F2` for the same workflow.

## Read on a phone

<p align="center">
  <img src="docs/phone.png" width="32%" alt="Mobile reading view">
  &nbsp;&nbsp;
  <img src="docs/phone-review.png" width="32%" alt="Mobile suggestion review">
</p>

Use the outline to jump to a heading, adjust text size with **Aa**, then tap a paragraph. The bottom toolbar lets you edit, take notes or open the assistant. Download or share a copy with supported browsers. Move files between devices yourself. Edits and notes do not sync automatically.

On a phone use a browser that can open local HTML files or host the app behind a private, authenticated HTTPS proxy. The loopback address on your laptop is local to that laptop. Set the proxy's upstream Host to `127.0.0.1:4173`. The included server has no user accounts or billing controls.

## Continue an edit

- On desktop, select prose without a draft and press `F2` to edit it in context. Apply with `Ctrl / ⌘ + Enter` or cancel with `Esc`. Table cells use a larger edit dialog.
- Changing the selection keeps your current conversation open. Use **+** to start a separate discussion about the same passage. Switch conversations in the drop-down without losing the selection. The pencil button lets you rename or delete a conversation.
- In **记录**, choose **对话** to resume a conversation, including an unsent draft or pending suggestion. Replies stay with the passage that started the request. If the original wording has changed, older suggestions are available for reference only.
- Choose **已改段落** to compare individual paragraphs to the original. Restoring one paragraph is undoable. The number warning highlights some changes in digits, percentages and comparisons. Always check the underlying results yourself.

![Compare changes with the original document](docs/changes.png)

To continue on another device, choose **导出副本 → 保存私人工作稿**. Transfer the resulting `.paperalong` file and load it with **打开论文**. Reading position is restored approximately within the paragraph. Saving and transfer are manual. This private file is **unencrypted** and includes the original document, edits, notes, conversations, candidates, drafts and extracted reference text. The source reference files and pending attachment selections are excluded. Version 0.2.0 workspaces open with a separate conversation for each previous passage. Keep it private. It excludes service credentials, pending replies and the previous undo stack.

## Work with sources

![Choose individual excerpts from a local library](docs/library.png)

Open **文献 → 导入文献** to add one or more PDFs, DOCX files, UTF-8 text, Markdown, BibTeX or RIS files. Each manuscript has its own library. Search by filename, text or citation key, then check up to three excerpts and preview them before clicking **附到本轮**. You can clear the manuscript selection to discuss sources on their own.

Only the selected excerpts (up to 1,600 UTF-16 code units each), filenames and locations accompany the next message in that conversation. Re-select excerpts after sending, even if the request fails. Earlier questions and answers may still mention those sources.

Each file can be up to 20 MB. The library holds up to 5 MB of extracted data. PDFs are limited to 300 pages and need a text layer. Page numbers refer to physical pages. Check columns, character recognition and references against the source. Common BibTeX and RIS fields are searchable. Citation insertion and automatic bibliography formatting are outside the scope of this preview.

## Optional model

Copy `.env.example` to `.env`, fill in the full URL for a Chat Completions endpoint, model identifier and optional API key, then restart. Remote endpoints require HTTPS. Loopback services may use HTTP.

~~~dotenv
PAPERALONG_CHAT_URL=https://example.invalid/v1/chat/completions
PAPERALONG_MODEL=your-model-name
PAPERALONG_API_KEY=
~~~

Use **讨论** to discuss a passage and **改写** to request a proposal. Refine the proposal in a follow-up, edit it manually, or pick individual changes. Only explicit confirmation updates the manuscript.

- Files are parsed in the browser. Each explicit request sends the selection, instruction, current candidate and up to four recent turns from the active conversation across selections to the configured service. You may also preview nearby prose with **前后文**. This adds up to 600 UTF-16 code units on each side for one request only. Recognized fields and formulas are represented by numbered placeholders. Plain text can include personal information. Your provider may charge for requests.
- Keep API keys on the server. Avoid `VITE_` variables for secrets. Do not expose an unauthenticated model proxy to the public.
- Save a private workspace before refreshing, switching files or closing the page. Only font size and line spacing are stored automatically. Manuscript downloads exclude the session's reference library, private notes and AI discussion. Original comments, revisions and metadata may still be present.

## Scope

The file limit is 20 MB. Edits stay within one paragraph or source line. [EigenPal Core](https://github.com/eigenpal/docx-editor) handles DOCX parsing, layout and targeted edits. Layout preview is read-only. Existing tracked revisions and complex structures can make individual paragraphs read-only. Export reopens the result to check document text, revision consistency and protected objects.

LaTeX support covers simple prose, commands, citations and some inline math. Complex environments may appear only in source view. The app does not compile TeX projects. Keep the original, and verify layout, fields, and revisions in your target editor before submission.

## Development

~~~sh
npm run dev
npm test
npm run build
npx playwright-core install chromium
npm run test:browser
npm run portable
npm run test:portable
~~~

The browser suite uses a local mock model. Set `CHROMIUM_PATH` to use a local browser executable.

Licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) and the generated `THIRD_PARTY_NOTICES.txt` for third-party licenses.
