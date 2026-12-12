import { getDocument, PDFWorker } from 'pdfjs-dist';
import PdfParser from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';
import type { Part } from './references.ts';

// Bundle the worker even in the offline single-file edition. Text extraction
// has no rendering step and needs no remote fonts, scripts or document URLs.
export async function readPdf(data: Uint8Array, signal?: AbortSignal) {
  signal?.throwIfAborted();
  // The build emits an inline classic worker, including on file: origins
  // where browsers can block module workers even from local blob URLs.
  const port = new PdfParser();
  const parser = PDFWorker.create({ port });
  const stopped = Promise.withResolvers<never>();
  const cancel = () => stopped.reject(Error('已取消导入。'));
  signal?.addEventListener('abort', cancel, { once: true });
  port.onerror = () => stopped.reject(Error('浏览器无法启动 PDF 解析，请更新浏览器或导入文字版。'));
  const timer = setTimeout(() => stopped.reject(Error('提取耗时过长，请尝试导入节选。')), 90000);
  try {
    return await Promise.race([extract(data, parser), stopped.promise]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    parser.destroy();
    port.terminate();
  }
}
async function extract(data: Uint8Array, parser: PDFWorker) {
  const task = getDocument({
    data,
    worker: parser,
    useWorkerFetch: false,
    disableWorkerRendering: true,
    useWasm: false,
    useSystemFonts: false,
    disableFontFace: true,
  });
  const sections: Part[] = [];
  try {
    const pdf = await task.promise.catch((e) => {
      if (e.name === 'PasswordException') throw Error('请先解除 PDF 密码保护。');
      throw Error('无法读取 PDF，请检查文件是否完整。');
    });
    if (pdf.numPages > 300) throw Error('PDF 超过 300 页，请先截取相关页面。');
    let size = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
        .join('');
      page.cleanup();
      if ((size += text.length) > 5 * 1024 * 1024)
        throw Error('PDF 提取文字超过 5 MB，请先截取相关页面。');
      if (text.trim()) sections.push({ location: '第 ' + i + ' 页', text });
    }
    return sections;
  } finally {
    await task.destroy();
  }
}
