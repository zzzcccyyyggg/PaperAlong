# PaperAlong · 同砚

[简体中文](README.md) · [Compatibility notes](docs/compatibility.md) · [Contributing](CONTRIBUTING.md)

Read an academic paper, ask a question about a sentence, and choose which edits to keep. PaperAlong runs on desktop and mobile browsers. The 0.8.0 preview has a Simplified Chinese interface and supports DOCX and single UTF-8 LaTeX files.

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

1. Click in the manuscript and type. Select text to replace it or ask AI for help. Use **编辑** or **手写建议** to draft a change and inspect the diff.
2. In the example, try **逐处选择** to keep only part of the suggestion. **应用修改** applies your choice. Undo and redo work at the manuscript level.
3. Select **导出副本** to download a copy. For DOCX you can track text insertions and deletions as native Word revisions. Private notes are available as a separate text download.

For an offline edition, run `npm run portable` after installing dependencies. Open `portable/PaperAlong.html` in a browser. The file includes the sample, document engine, math fonts and notices. It disables remote model requests.

## Connect an existing platform

The optional [hosted mode](docs/platform.md) lets a platform supply sign-in, model access and usage accounting per user. The workspace keeps manuscripts, drafts and project history in its own data volume. Changing accounts locks the previous tab until its original owner signs in again. Configure branding, links, theme and storage limits at runtime. See [container deployment and release verification](docs/releases.md). Both guides are in Chinese.

Editing, saving, exporting and local reference matching do not invoke a model. Discussion, revision and explicit AI-assisted searches can each incur usage. Standalone installations and the offline edition work independently of this integration.

## Write directly in the manuscript

![Selecting text opens a toolbar beside the passage](docs/selection.png)

Click or tap in **正文** to place the caret and start writing. Enter starts a new paragraph at the caret. Backspace at the beginning or Delete at the end joins adjacent text. Select anything from a word to several pages, then type to replace it, copy, cut or paste plain text. You can undo a run of typing, a paste or an accepted suggestion in one step. Pasting from Word or the web into the manuscript preserves blank lines, converts soft returns and page breaks to newlines, and replaces tabs with two spaces. Pasted text inherits the formatting at the insertion point. Dragging text into the manuscript copies it to the drop location.

- **Ask about a passage.** Select the text first. On desktop choose **问 AI**, **润色** or **扩写**, or press `Alt + K`. On a phone, long-press and adjust the selection handles. Tap **润色** to open the selection assistant or **讨论** for the full conversation. You can ask the assistant to combine several sentences or put a conclusion on a new line. Each model request accepts up to 6,000 UTF-16 code units of selected text.
- **Review the reply.** Choose a conversation in the card and preview the request before sending. Use **先改一改** to refine the proposal in the focus editor or **采纳** to apply it.
- **Try a draft.** Cloud projects autosave edits to the manuscript. For a separate draft, place the caret where you want to insert text and choose **打草稿**. Resume with **继续草稿** and insert it with **添加到正文**. For local work, download a private workspace before leaving.

New manuscripts and drafts preserve blank lines and indentation. To replace a manuscript that contains only a title and plain prose, select all and paste the new title and body together. The first line replaces the title. Cutting or deleting the entire selection or typing a new title leaves a blank body line. Press Enter at the end of the title to start writing there. If you undo the line where you started a draft, check the new insertion point when you reopen the draft.

## Edit on the Word page

When you open a DOCX, **正文** shows editable pages using the paper dimensions and margins in the file. The workspace reads the manuscript's fonts, sizes, colors, line spacing, alignment and indents. It also displays common table widths, borders and shading, plus recognizable header and footer text and page numbers.

Use the toolbar above the page on desktop or mobile. On narrow screens, tap **…** for **更多格式** (more formatting options).

- **Format text.** Select text or set the font, size and color before typing. Choose a preset size or enter a point value. To turn H2O into H₂O, select the 2 and choose **下标** (subscript). The toolbar also offers superscript and strikethrough. Use Ctrl or ⌘ with B, I or U for bold, italic or underline.
- **Adjust spacing.** Place the caret or select several lines, then choose an alignment. Open **行距和缩进** to set line spacing, first-line indentation and spacing before and after the text.
- **Insert a table.** Click in the text outside a table, then open **表格**. Choose a size on the grid or enter the row and column counts and select **插入表格**. Use `Tab` and `Shift + Tab` to move between cells. Click in the new table to resize it (**调整行列**), continue writing below it (**表后写作**) or delete it (**删除表格**). Move text out of any cells you plan to remove before shrinking the table.
- **Style a table.** Click a cell to type in it. Open **表格** to set cell shading, change the width of the whole table or choose a grid, a three-line table or no borders. Imported Word tables support these edits and retain their rows, columns and merged cells. Paste one line per cell. A single trailing line break from a spreadsheet is ignored.

**The tracked Word copy marks text insertions and deletions.** Both Word copies apply formatting and new tables, including their contents, directly. To reverse those changes, use the workspace's undo or change history before exporting.

Desktop and mobile both start with **适应宽度** (fit width). Select **缩放** or the current percentage to zoom the whole page without changing font sizes or line spacing in the file. Use **版式** for a read-only check with the document engine, then return to **正文** to keep writing.

The browser paginates the text using available fonts. A substitute font can change wrapping and page breaks. Complex tables, floating objects, header and footer graphics, and custom page numbering can look different or be missing. Neither view guarantees a pixel-perfect match with Microsoft Word. Check the exported file in the target application before submission.

## Start a paper and sync a project

Choose **导入论文** to open a DOCX, single UTF-8 TeX file or .paperalong workspace. You can also drop a file onto the page. Guests open it locally. Signed-in authors can choose **仅在本机打开** for local editing or **保存到云端** to create a separate synced project, even if a project has the same name. Importing does not call a model. PDFs belong in the reference library.

Choose **新建论文** and enter a title for a new DOCX or LaTeX document. You can paste existing text or start with just a title. The caret starts on an empty line beneath the title when the body is blank. Word supports tracking inserted text and paragraph breaks. The TeX exporter escapes new prose.

Accounts and cloud storage are optional. See the [self-hosting guide in Chinese](docs/projects.md). Set `PAPERALONG_DATA_DIR` to a private writable directory outside the application and set `PAPERALONG_INVITE` to a long random invitation code. Restart the production server. Register via **注册账号** and clear the invitation variable to disable registration. Accounts have 256 MiB each by default. Set `PAPERALONG_QUOTA_MB` to configure a different limit. Account mode requires login for model requests.

Use **保存到云端** to add an existing local file. The server stores the original manuscript, edits, drafts, conversations, notes, references as extracted text, and reading position. Administrators can read this data. Sign in with the same account on both devices. Wait for **已同步** before leaving. If only the reading position or selection changed on the other device, the editor verifies the saved content and continues syncing. New tabs start at the project list. On reload the app uses the current tab’s project ID, when available, to reopen the manuscript after checking account access. Conflicts can be saved as separate copies. Use **历史版本** for manual checkpoints and restore. The server retains up to 20 previous versions. There is no live coediting or automatic merge.

![Project index with draft and pending suggestion counts](docs/home.png)

Search by name or filter for unfinished drafts and pending proposals. The index loads summary data. Older projects gain counts on the next save. Select a draft count to resume a passage, or a proposal count to return to the corresponding conversation.

Use **继续写作** in the outline or `Alt + J` to resume drafts, suggestions and notes. Search manuscript text with `Ctrl / ⌘ + Shift + F`. Use **带入写作** to edit a proposal as a working draft, **查找对话** to search the current conversation, and **发送预览** to inspect the context before sending to a configured model.

## Write on a phone

Tap the page and type. To try wording before committing it, **打草稿** and the focus editor offer caret controls, paired punctuation and local undo. **添加并继续** inserts the draft and keeps the keyboard focused for your next draft.

<p align="center">
  <img src="docs/phone-writing.png" width="31%" alt="Focus editor and local undo">
  <img src="docs/phone-compare.png" width="31%" alt="Compare before applying the edit">
  <img src="docs/phone-handoff.png" width="31%" alt="Review the draft before sending it to the assistant">
</p>

1. Select a passage and tap **编辑**. Use the arrow buttons to undo or redo typing, insert paired punctuation, and restore missing placeholders at the cursor. Tap **对照** to compare both versions.
2. Use **上一处** and **下一处** to move between editable passages, or **上一格** and **下一格** to move between table cells. Leaving the editor with **收起** or moving on retains unfinished text and the cursor in this tab. Resume with **草稿** or **续写**.
3. Tap **应用修改** to commit one edit or **应用并继续** to commit and advance. Each applied edit has its own undo step. You can save an unfinished change as a draft, including text with missing placeholders.
4. **交给 AI** previews your draft in the active conversation. Sending a message sends that draft. The draft replaces the candidate for that message. Returning to writing, changing conversations or closing the assistant clears the attachment.
5. In local mode, save a private workspace before closing or refreshing. Open **记录 → 草稿** to review archived drafts if the source wording has changed.

On desktop, use the focus editor button or `Shift + F2` for the same workflow. Both private workspaces and cloud projects preserve Word formatting changes and new tables. Update both devices before switching between them. Older clients will refuse to open workspaces containing these edits.

## Read on a phone

<p align="center">
  <img src="docs/phone.png" width="32%" alt="Mobile reading view">
  &nbsp;&nbsp;
  <img src="docs/phone-review.png" width="32%" alt="Mobile suggestion review">
</p>

Use the outline to jump to a heading. Zoom Word pages with **缩放**. For LaTeX, use **Aa** to adjust text size and line spacing or **源码** to view the source. Long-press and select text to bring up the bottom toolbar for editing, notes and discussion. Download or share a copy with supported browsers. Use cloud projects or transfer a private workspace file.

On a phone use a browser that can open local HTML files or host the app behind a private, authenticated HTTPS proxy. The loopback address on your laptop is local to that laptop. Set the proxy's upstream Host to `127.0.0.1:4173`. Overwrite `X-Forwarded-Host` with the public host and `X-Forwarded-Proto` with `https`. Allow uploads of 30 MiB. There are no model billing controls.

## Continue an edit

- On desktop, select text and press `F2` to edit the selection separately. In the inline editor, apply with `Ctrl / ⌘ + Enter` or cancel with `Esc`.
- Changing the selection keeps your current conversation open. Use **+** to start a separate discussion about the same passage. Switch conversations in the drop-down without losing the selection. The pencil button lets you rename or delete a conversation.
- In **记录**, choose **对话** to resume a conversation, including an unsent draft or pending suggestion. Replies stay with the passage that started the request. If the original wording has changed, older suggestions are available for reference only.
- Choose **记录 → 修改记录** to compare changes with the original. Use **还原** to restore the original text and formatting together, **移除新增内容** to remove added text or **删除表格** to delete a new table. Use **撤销** to reverse a recent merge or deletion in one step. The number warning highlights some changes in digits, percentages and comparisons. Always check the underlying results yourself.

![Compare changes with the original document](docs/changes.png)

For manual transfer, choose **导出副本 → 保存私人工作稿**. Transfer the resulting `.paperalong` file and load it with **导入论文**. The app restores your approximate reading position. Saving and transfer are manual. This private file is **unencrypted** and includes the original document, edits, notes, conversations, candidates, drafts and extracted reference text. The source reference files and pending attachment selections are excluded. Version 0.2.0 workspaces open with a separate conversation for each previous passage. Keep it private. It excludes service credentials, pending replies and the previous undo stack.

## Work with sources

Choose **引用** on the selection toolbar to find and insert a saved reference. Select a numbered marker such as `[1]` to inspect the matching project entry. Search and navigate extracted passages in that source. Related passages are ranked locally and need verification. BibTeX and RIS lookups stay within the cited record. Manual entries have no source text. Number matching also picks up manually typed markers with the same number. Native citation fields remain protected.

![Choose individual excerpts from a local library](docs/library.png)

Open **文献 → 导入文献** to add one or more PDFs, DOCX files, UTF-8 text, Markdown, BibTeX or RIS files. Each manuscript has its own library. Search by filename, text or citation key, then check up to three excerpts and preview them before clicking **附到本轮**. You can clear the manuscript selection to discuss sources on their own.

Automatic retrieval matches the question and selection against this project's extracted text. Preview it or turn it off in the assistant. Manual picks take precedence for one request. Up to three excerpts with filenames and locations accompany the message, each up to 1,600 UTF-16 code units. The optional **让 AI 检索** action uses one additional model call with the question and selection to generate search terms. Review local matches before attaching them.

Each file can be up to 20 MB. The library holds up to 5 MB of extracted data. PDFs are limited to 300 pages and need a text layer. Page numbers refer to physical pages. Check columns, character recognition and references against the source. Common BibTeX and RIS fields are searchable. Use **引用** to confirm bibliographic details and add a numbered citation. **引用管理** supports manual entries, an appended bibliography, TXT and BibTeX downloads. Citations and the appended list are plain text. Update the text manually after editing an entry.

## Optional model

Copy `.env.example` to `.env`, fill in the full URL for a Chat Completions endpoint, model identifier and optional API key, then restart. Remote endpoints require HTTPS. Loopback services may use HTTP.

~~~dotenv
PAPERALONG_CHAT_URL=https://example.invalid/v1/chat/completions
PAPERALONG_MODEL=your-model-name
PAPERALONG_API_KEY=
~~~

Use **讨论** to discuss a passage and **改写** to request a proposal. Refine the proposal in a follow-up, edit it manually, or pick individual changes. Only explicit confirmation updates the manuscript.

- Files are parsed in the browser. Each regular request sends any reference excerpts along with the selection, instruction, current candidate and up to four recent turns from the active conversation across selections to the configured service. You may also preview nearby prose with **前后文**. This adds up to 600 UTF-16 code units on each side for one request only. Recognized fields and formulas are represented by numbered placeholders. Plain text can include personal information. Your provider may charge for requests.
- Keep API keys on the server. Avoid `VITE_` variables for secrets. Do not expose an unauthenticated model proxy to the public.
- In local mode, save a private workspace before refreshing, switching files or closing the page. Word zoom affects only the current view. LaTeX font size and line spacing persist locally. The current cloud project ID is kept in session storage for reloads. Manuscript downloads exclude the session's reference library, private notes and AI discussion. Original comments, revisions and metadata may still be present.

## Scope

The file limit is 20 MB. Structural edits stop at protected fields, table boundaries and complex layout elements. Moved text can inherit its destination formatting. [EigenPal Core](https://github.com/eigenpal/docx-editor) handles DOCX parsing, layout and targeted edits. The **版式** preview is read-only. Existing tracked revisions and complex structures can restrict editing in the affected text. Export reopens the result to check document text, revision consistency and protected objects.

LaTeX support covers simple prose, commands, citations and some inline math. Complex environments may appear only in source view. The app does not compile TeX projects. Keep the original, and verify layout, fields, and revisions in your target editor before submission.

## Development

~~~sh
npm run dev
npm test
npm run build
npx playwright-core install chromium
npm run test:browser
npm run test:cloud
npm run test:hosted
npm run portable
npm run test:portable
~~~

The browser suite uses a local mock model. Set `CHROMIUM_PATH` to use a local browser executable.

Licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) and the generated `THIRD_PARTY_NOTICES.txt` for third-party licenses.
