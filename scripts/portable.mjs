import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { notices } from './notices.mjs';

// One local file, including the example and the layout engine. No web server
// or external fonts are needed. Network connections are blocked in this edition.
const result = await build({
  configFile: false,
  envDir: false,
  plugins: [react()],
  publicDir: false,
  build: {
    target: 'es2022',
    cssCodeSplit: false,
    assetsInlineLimit: Infinity,
    write: false,
    rolldownOptions: { input: 'src/main.tsx', output: { codeSplitting: false, format: 'es' } },
  },
});
const outputs = result.output;
if (outputs.length !== 2 || !outputs.some((a) => a.fileName.endsWith('.css')))
  throw Error('Unexpected assets ' + outputs.map((a) => a.fileName));
const css = outputs.find((a) => a.type === 'asset').source;
const code = outputs.find((a) => a.type === 'chunk').code;
const icon = 'data:image/svg+xml;base64,' + (await readFile('public/mark.svg')).toString('base64');
const sample =
  'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,' +
  (await readFile('public/canopy.docx')).toString('base64');
const licenses = [await readFile('NOTICE', 'utf8'), await readFile('LICENSE', 'utf8'), notices()].join(
  '\n\n',
);
const html = (await readFile('index.html', 'utf8'))
  .replace(
    '</body>',
    () =>
      '<template id="third-party-notices">' +
      licenses.replaceAll('&', '&amp;').replaceAll('<', '&lt;') +
      '</template></body>',
  )
  .replace(
    '<head>',
    "<head>\n<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; img-src blob: data:; font-src blob: data:; connect-src data: blob:; worker-src blob:; base-uri 'none'\">",
  )
  .replace('</head>', () => '<style>' + css + '</style></head>')
  .replace(
    '<script type="module" src="/src/main.tsx"></script>',
    () => '<script type="module">' + code.replace(/<\/script/gi, '<\\/script') + '</script>',
  )
  .replaceAll('/canopy.docx', sample)
  .replaceAll('/mark.svg', icon);
await mkdir('portable', { recursive: true });
await writeFile('portable/PaperAlong.html', html);
console.log('Wrote portable/PaperAlong.html');
