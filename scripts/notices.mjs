import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Keep the notices of the packages bundled by the DOCX engine as well as its own.
export function notices() {
  const read = (path) => readFileSync(path, 'utf8');
  const documents = [
    'PaperAlong · Third-party notices\n\nThe web build bundles and minifies code from the following packages. Original titles, copyright notices and license terms are retained below.',
  ];
  for (const [directory, dependency] of Object.entries(JSON.parse(read('package-lock.json')).packages)) {
    if (!directory || dependency.dev || dependency.optional) continue;
    const files = readdirSync(directory).filter((s) =>
      /^(license|third_party_notices|notice|copying)(\.\w+)?$/i.test(s),
    );
    const pkg = JSON.parse(read(join(directory, 'package.json')));
    documents.push('===== ' + pkg.name + ' ' + pkg.version + ' · ' + pkg.license + ' =====');
    if (pkg.name === '@docx-editor.dev/core') {
      for (const name of readdirSync(join(directory, 'licenses'))) files.push(join('licenses', name));
    }
    // This package declares MIT and the author in package.json, without shipping
    // a separate license file. Reuse the standard MIT permission text.
    if (pkg.name === '@nodable/entities' && pkg.license === 'MIT' && files.length === 0) {
      documents.push(
        'MIT License\n\nCopyright (c) ' +
          pkg.author +
          '\n\n' +
          read('node_modules/fflate/LICENSE').slice(
            read('node_modules/fflate/LICENSE').indexOf('Permission is hereby'),
          ),
      );
    } else if (!files.length) throw Error('Missing license for ' + pkg.name);
    for (const name of files) documents.push(read(join(directory, name)));
  }
  return documents.join('\n\n');
}
