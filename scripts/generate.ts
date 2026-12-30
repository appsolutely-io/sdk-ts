import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { generatedFiles, generatedDrift } from './lib/generate.ts';
import { SPEC_FILE } from './lib/spec.ts';

const { values } = parseArgs({ options: { check: { type: 'boolean', default: false } } });
const document = readFileSync(SPEC_FILE, 'utf8');

if (values.check) {
  const drift = await generatedDrift(document);
  if (drift !== null) {
    console.error(drift);
    process.exit(1);
  }
  console.log('Generated files are up to date.');
} else {
  for (const [file, content] of await generatedFiles(document)) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    console.log(`Wrote ${relative(process.cwd(), file)}.`);
  }
}
