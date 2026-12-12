// Tiny, uncompressed two-page PDF with a standard font. No third-party content.
export function pdfFixture(
  first = 'Shade is correlated with comfort.',
  second = 'Wind speed may affect reported comfort.',
) {
  const page = (stream) =>
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents ' +
    stream +
    ' 0 R >>';
  const stream = (text) => {
    const body = 'BT /F1 14 Tf 40 700 Td (' + text + ') Tj ET';
    return '<< /Length ' + body.length + ' >>\nstream\n' + body + '\nendstream';
  };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    page(6),
    page(7),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream(first),
    stream(second),
  ];
  let pdf = '%PDF-1.4\n';
  let xref = 'xref\n0 8\n0000000000 65535 f \n';
  objects.forEach((obj, i) => {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += i + 1 + ' 0 obj\n' + obj + '\nendobj\n';
  });
  return Buffer.from(
    pdf + xref + 'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n',
  );
}
