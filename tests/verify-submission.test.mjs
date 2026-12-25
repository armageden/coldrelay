import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  EXPECTED_SCREENSHOTS,
  FORBIDDEN_PUBLIC_COPY,
  extractDevpostBlock,
  isValidYouTubeUrl,
  placeholderTokens,
  pngDimensions,
  validateDevpostCopy,
  validateOtari,
  validateScreenshotSet,
  validateVideoMetadata,
  youtubeUrlsIn,
} from '../scripts/verify-submission.mjs';

const GOOD_COPY = [
  '## ColdRelay',
  '**Try it:** https://coldrelay-desk.pages.dev',
  'Open Agentic Web. $4,199.06 landed; $1,388.92 (24.9%) saved; +20 d shelf-life; economy point $4,099.06.',
  '**Demo video:** https://youtu.be/abc123XYZ',
  'Source: https://github.com/armageden/coldrelay (MIT).',
  '**Scope & limitations:** local receipt, heuristic search, demo fixtures.',
].join('\n');

function png(width, height) {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

test('extractDevpostBlock finds the markdown fence after the heading', () => {
  const doc = '## Devpost copy\n\n```markdown\nHELLO\n```\n\n## Next\n```markdown\nWRONG\n```';
  assert.equal(extractDevpostBlock(doc), 'HELLO\n');
  assert.equal(extractDevpostBlock('no heading'), null);
});

test('placeholderTokens flags uppercase bracket tokens only', () => {
  assert.deepEqual(placeholderTokens('watch [YOUTUBE_DEMO_URL] and [Link](https://x)'), ['[YOUTUBE_DEMO_URL]']);
  assert.deepEqual(placeholderTokens('[CI](.github/workflows/ci.yml) [LICENSE](LICENSE)'), []);
  assert.deepEqual(placeholderTokens('[A] [DEMO_TEAM] [lower]'), ['[A]', '[DEMO_TEAM]']);
  assert.deepEqual(placeholderTokens('clean text'), []);
});

test('validateDevpostCopy accepts a compliant pitch block and the shipped copy meets the contract', () => {
  assert.deepEqual(validateDevpostCopy(GOOD_COPY), []);

  const submit = readFileSync(new URL('../docs/00-how-to/submit-hackathon.md', import.meta.url), 'utf8');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const block = extractDevpostBlock(submit);
  assert.ok(block, 'Devpost copy block exists');
  const errors = validateDevpostCopy(block).filter(
    (error) => !error.includes('[YOUTUBE_DEMO_URL]') && !error.includes('YouTube'),
  );
  assert.deepEqual(errors, [], 'only the intentional pre-upload YouTube placeholder may remain');
  for (const forbidden of FORBIDDEN_PUBLIC_COPY) {
    assert.ok(!readme.includes(forbidden), `README must not contain forbidden copy: ${forbidden}`);
    assert.ok(!block.includes(forbidden), `Devpost copy must not contain forbidden copy: ${forbidden}`);
  }
  const allCopy = `${block}\n${submit}\n${readme}`;
  for (const required of [
    '56',
    '241',
    '297',
    '20',
    'Open Agentic Web',
    'CMS Medicaid NADAC',
    'Ed25519',
    'options.catalog',
    '/mcp',
    'row 118',
    'agentic_websites.md',
  ]) {
    assert.ok(allCopy.includes(required), `shipped copy should mention "${required}"`);
  }
  for (const stale of [
    'next step is a pilot with a clinic network',
    '48 tests',
    '50 tests',
    '215 tests',
    '265 total',
    '9187455',
  ]) {
    assert.ok(!allCopy.includes(stale), `shipped copy must not contain stale claim "${stale}"`);
  }
});

test('validateDevpostCopy rejects placeholders, audit headings, missing numbers and no video', () => {
  const bad = [
    'Unverified: Flow 2. Honest privacy claim. Hardened boundary. Verified counts.',
    'Rogue Peer Red-Team neutralized. sly_data Privacy Lock. Nash recommendation. dominates any single-hub.',
    /* missing Try it / Open Agentic Web / all numbers / links */
  ].join('\n');
  const errors = validateDevpostCopy(bad);
  assert.ok(errors.some((error) => error.includes('Unverified:')));
  assert.ok(errors.some((error) => error.includes('Honest privacy claim')));
  assert.ok(errors.some((error) => error.includes('Rogue Peer Red-Team')));
  assert.ok(errors.some((error) => error.includes('Nash recommendation')));
  assert.ok(errors.some((error) => error.includes('missing required text')));
  assert.ok(errors.some((error) => error.includes('YouTube')));
  assert.ok(validateDevpostCopy('').length > 0);
});

test('validateDevpostCopy catches unresolved placeholders in an otherwise good block', () => {
  const errors = validateDevpostCopy(`${GOOD_COPY}\n**Demo video:** [YOUTUBE_DEMO_URL]`);
  assert.ok(errors.some((error) => error.includes('[YOUTUBE_DEMO_URL]')));
});

test('YouTube URL validation accepts public watch links and rejects malformed ones', () => {
  assert.equal(isValidYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
  assert.equal(isValidYouTubeUrl('https://youtu.be/dQw4w9WgXcQ'), true);
  assert.equal(isValidYouTubeUrl('http://youtube.com/watch?v=dQw4w9WgXcQ'), false);
  assert.equal(isValidYouTubeUrl('https://youtube.com/watch?v=short'), false);
  assert.equal(isValidYouTubeUrl('https://example.com/watch?v=dQw4w9WgXcQ'), false);
  assert.equal(isValidYouTubeUrl('[YOUTUBE_DEMO_URL]'), false);
  assert.deepEqual(youtubeUrlsIn('a https://youtu.be/abc123XYZ b https://example.com/x'), ['https://youtu.be/abc123XYZ']);
});

test('pngDimensions reads IHDR width and height and rejects non-PNG bytes', () => {
  assert.deepEqual(pngDimensions(png(1440, 900)), { width: 1440, height: 900 });
  assert.equal(pngDimensions(Buffer.from('not a png')), null);
  const noIhdr = png(10, 10);
  noIhdr.write('JUNK', 12, 'ascii');
  assert.equal(pngDimensions(noIhdr), null);
});

test('validateScreenshotSet requires all five exact sizes', () => {
  const files = {};
  for (const [name, size] of Object.entries(EXPECTED_SCREENSHOTS)) files[name] = png(size.width, size.height);
  assert.deepEqual(validateScreenshotSet(files), []);
  files['01-pareto-workbench.png'] = png(1440, 1640);
  delete files['05-mobile-390.png'];
  files['02-consent-card.png'] = Buffer.alloc(0);
  const errors = validateScreenshotSet(files);
  assert.ok(errors.some((error) => error.includes('01-pareto-workbench.png') && error.includes('1440x1640')));
  assert.ok(errors.some((error) => error.includes('05-mobile-390.png')));
  assert.ok(errors.some((error) => error.includes('02-consent-card.png')));
});

test('validateVideoMetadata requires audio + video and a 15-120s duration', () => {
  const good = { format: { duration: '49.416667' }, streams: [{ codec_type: 'video' }, { codec_type: 'audio' }] };
  assert.deepEqual(validateVideoMetadata(good), []);
  assert.ok(validateVideoMetadata({ format: { duration: '49' }, streams: [{ codec_type: 'video' }] })
    .some((error) => error.includes('audio stream')));
  assert.ok(validateVideoMetadata({ format: { duration: '120' }, streams: [{ codec_type: 'video' }, { codec_type: 'audio' }] })
    .some((error) => error.includes('too long')));
  assert.ok(validateVideoMetadata({ format: { duration: '10' }, streams: [{ codec_type: 'video' }, { codec_type: 'audio' }] })
    .some((error) => error.includes('too short')));
  assert.ok(validateVideoMetadata({ format: {}, streams: [] }).length >= 2);
});

test('validateOtari requires an email and substantive feedback', () => {
  assert.deepEqual(validateOtari('clinic@example.org', 'The key setup flow was unclear; add a copyable endpoint example.'), []);
  assert.ok(validateOtari('not-an-email', '').length === 2);
  assert.ok(validateOtari('a@b.co', 'too short').some((error) => error.includes('>=40')));
  assert.ok(validateOtari('a@b.co', '[PLACEHOLDER_FEEDBACK]'.repeat(5)).some((error) => error.includes('placeholder')));
});
