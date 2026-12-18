#!/usr/bin/env node
// Pre-submit verification gate for ColdRelay's hackathon submission.
//
// This is an opt-in CLI (not part of `npm test`/CI) because it validates real
// submission artifacts that only exist after the human recording/upload steps:
// the Devpost paste block, the five screenshots, the narrated video, and the
// Otari account fields. The pure helpers are exported for `tests/verify-submission.test.mjs`.
//
// Usage:
//   COLDRELAY_OTARI_EMAIL=you@example.com \
//   COLDRELAY_OTARI_FEEDBACK='<a real problem you faced with Otari and an improvement>' \
//   COLDRELAY_VIDEO_FILE=assets/demo/coldrelay-demo.mp4 \
//   npm run verify:submission

import { existsSync, readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Exact viewport sizes the submission screenshots must have. */
export const EXPECTED_SCREENSHOTS = Object.freeze({
  '01-pareto-workbench.png': { width: 1440, height: 900 },
  '02-consent-card.png': { width: 1440, height: 900 },
  '03-peer-write-window.png': { width: 1440, height: 900 },
  '04-receipt-ledger.png': { width: 1440, height: 900 },
  '05-mobile-390.png': { width: 390, height: 844 },
});

/** Audit-report strings and stale overclaims that must not be in the Devpost copy. */
export const FORBIDDEN_PUBLIC_COPY = Object.freeze([
  'Unverified:',
  'Honest privacy claim',
  'Hardened boundary',
  'Verified counts',
  'Rogue peer neutralized',
  'Rogue Peer Red-Team',
  'sly_data Privacy Lock',
  'Nash recommendation',
  'dominates any single-hub',
]);

/** Copy that must be present in the paste-ready Devpost block. */
export const REQUIRED_PUBLIC_COPY = Object.freeze([
  'Try it',
  'Open Agentic Web',
  '$4,199.06',
  '$1,388.92',
  '24.9%',
  '+20',
  '$4,099.06',
  'https://coldrelay-desk.pages.dev',
  'https://github.com/armageden/coldrelay',
  'MIT',
]);

const PLACEHOLDER_RE = /\[[A-Z][A-Z0-9_]*\](?!\()/g;
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'www.youtu.be',
]);

/** Return `[PLACEHOLDER]`-style tokens found in text. */
export function placeholderTokens(text) {
  if (typeof text !== 'string') return [];
  return [...new Set(text.match(PLACEHOLDER_RE) ?? [])];
}

/** Extract the ```markdown fence that follows the `## Devpost copy` heading. */
export function extractDevpostBlock(markdown) {
  if (typeof markdown !== 'string') return null;
  const heading = markdown.match(/^##\s+Devpost copy\s*$/m);
  if (!heading || heading.index === undefined) return null;
  const after = markdown.slice(heading.index);
  const fence = after.match(/```markdown\r?\n([\s\S]*?)```/);
  return fence ? fence[1] : null;
}

/** True for a syntactically valid public YouTube watch URL. */
export function isValidYouTubeUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return false;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return false;
  if (url.hostname.toLowerCase().endsWith('youtu.be')) {
    return /^\/[A-Za-z0-9_-]{6,}$/.test(url.pathname);
  }
  if (url.pathname === '/watch') {
    return /^[A-Za-z0-9_-]{6,}$/.test(url.searchParams.get('v') ?? '');
  }
  return false;
}

/** Return every http(s) URL in text that looks like YouTube. */
export function youtubeUrlsIn(text) {
  if (typeof text !== 'string') return [];
  const matches = text.match(/https?:\/\/[^\s)\]>"']+/g) ?? [];
  return matches.filter((candidate) => {
    try {
      return YOUTUBE_HOSTS.has(new URL(candidate).hostname.toLowerCase());
    } catch {
      return false;
    }
  });
}

/** Validate the Devpost paste block copy and return a list of errors. */
export function validateDevpostCopy(text) {
  const errors = [];
  if (typeof text !== 'string' || text.trim() === '') {
    return ['Devpost paste block is missing or empty.'];
  }
  const placeholders = placeholderTokens(text);
  for (const token of placeholders) errors.push(`Devpost copy still contains placeholder ${token}.`);
  for (const forbidden of FORBIDDEN_PUBLIC_COPY) {
    if (text.includes(forbidden)) errors.push(`Devpost copy contains forbidden audit/stale text: "${forbidden}".`);
  }
  for (const required of REQUIRED_PUBLIC_COPY) {
    if (!text.includes(required)) errors.push(`Devpost copy is missing required text: "${required}".`);
  }
  if (!/scope\s*(?:&|and)\s*limitations/i.test(text) && !/\blimitations\b/i.test(text)) {
    errors.push('Devpost copy is missing a Scope and limitations paragraph.');
  }
  const yt = youtubeUrlsIn(text);
  if (yt.length === 0) {
    errors.push('Devpost copy is missing a public YouTube demo URL.');
  } else if (!yt.some(isValidYouTubeUrl)) {
    errors.push(`Devpost copy has a YouTube URL that is not a valid public watch link: ${yt[0]}`);
  }
  return errors;
}

/** Read width/height from a PNG IHDR chunk; null when the bytes are not a PNG. */
export function pngDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let index = 0; index < signature.length; index += 1) {
    if (buffer[index] !== signature[index]) return null;
  }
  const chunkType = buffer.subarray(12, 16).toString('ascii');
  if (chunkType !== 'IHDR') return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

/** Validate a map of screenshot name -> PNG Buffer against the expected sizes. */
export function validateScreenshotSet(screenshots) {
  const errors = [];
  for (const [name, expected] of Object.entries(EXPECTED_SCREENSHOTS)) {
    const buffer = screenshots?.[name];
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      errors.push(`Missing or empty screenshot assets/screenshots/${name}.`);
      continue;
    }
    const size = pngDimensions(buffer);
    if (!size) {
      errors.push(`assets/screenshots/${name} is not a valid PNG.`);
      continue;
    }
    if (size.width !== expected.width || size.height !== expected.height) {
      errors.push(
        `assets/screenshots/${name} is ${size.width}x${size.height}; expected ${expected.width}x${expected.height}.`,
      );
    }
  }
  return errors;
}

/** Validate ffprobe JSON metadata for the narrated demo video. */
export function validateVideoMetadata(metadata) {
  const errors = [];
  if (!metadata || typeof metadata !== 'object') return ['Video metadata is missing.'];
  const duration = Number(metadata.format?.duration);
  if (!Number.isFinite(duration)) errors.push('Video duration is missing.');
  else if (duration <= 15) errors.push(`Video is too short (${duration.toFixed(1)}s; expected 15-120s).`);
  else if (duration >= 120) errors.push(`Video is too long (${duration.toFixed(1)}s; must be under 120s).`);
  const types = Array.isArray(metadata.streams) ? metadata.streams.map((stream) => stream?.codec_type) : [];
  if (!types.includes('video')) errors.push('Video file has no video stream.');
  if (!types.includes('audio')) errors.push('Video file has no audio stream; the hackathon requires the entrant explaining the project.');
  return errors;
}

/** Validate the Otari account email and feedback required by the challenge. */
export function validateOtari(email, feedback) {
  const errors = [];
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    errors.push('COLDRELAY_OTARI_EMAIL must be the Otari account email address.');
  }
  const text = typeof feedback === 'string' ? feedback.trim() : '';
  if (text.length < 40) {
    errors.push('COLDRELAY_OTARI_FEEDBACK must describe a real problem you faced and how Otari could improve (>=40 chars).');
  } else if (placeholderTokens(text).length > 0) {
    errors.push('COLDRELAY_OTARI_FEEDBACK still contains a placeholder token.');
  }
  return errors;
}

function main() {
  const errors = [];
  const submitPath = join(ROOT, 'docs/00-how-to/submit-hackathon.md');
  const readmePath = join(ROOT, 'README.md');
  const submitText = existsSync(submitPath) ? readFileSync(submitPath, 'utf8') : '';
  const readmeText = existsSync(readmePath) ? readFileSync(readmePath, 'utf8') : '';

  const block = extractDevpostBlock(submitText);
  errors.push(...validateDevpostCopy(block ?? ''));
  for (const [label, text] of [['submit doc', submitText], ['README', readmeText]]) {
    const placeholders = placeholderTokens(text);
    for (const token of placeholders) errors.push(`${label} still contains placeholder ${token}.`);
  }
  if (!/##\s+Pre-submit human checklist/i.test(submitText)) {
    errors.push('Submit doc is missing the Pre-submit human checklist section.');
  }

  const screenshots = {};
  for (const name of Object.keys(EXPECTED_SCREENSHOTS)) {
    const file = join(ROOT, 'assets/screenshots', name);
    screenshots[name] = existsSync(file) ? readFileSync(file) : null;
  }
  errors.push(...validateScreenshotSet(screenshots));

  const videoPath = resolve(ROOT, process.env.COLDRELAY_VIDEO_FILE || 'assets/demo/coldrelay-demo.mp4');
  if (!existsSync(videoPath) || statSync(videoPath).size === 0) {
    errors.push(`Video file is missing or empty: ${videoPath}`);
  } else {
    const probe = spawnSync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration:stream=codec_type',
      '-of', 'json',
      videoPath,
    ], { encoding: 'utf8' });
    if (probe.error && probe.error.code === 'ENOENT') {
      errors.push('ffprobe is required to validate the demo video (install ffmpeg/ffprobe and rerun).');
    } else if (probe.status !== 0) {
      errors.push(`ffprobe failed on ${videoPath}: ${(probe.stderr || '').trim().slice(0, 200)}`);
    } else {
      try {
        errors.push(...validateVideoMetadata(JSON.parse(probe.stdout)));
      } catch {
        errors.push('ffprobe returned invalid JSON for the demo video.');
      }
    }
  }

  errors.push(...validateOtari(process.env.COLDRELAY_OTARI_EMAIL, process.env.COLDRELAY_OTARI_FEEDBACK));

  if (errors.length > 0) {
    console.error(`Submission verification FAILED (${errors.length} issue${errors.length === 1 ? '' : 's'}):`);
    for (const error of errors) console.error(`- ${error}`);
    process.exit(1);
  }
  console.log(JSON.stringify({
    ok: true,
    devpostBlock: true,
    screenshots: Object.keys(EXPECTED_SCREENSHOTS),
    video: videoPath,
    otari: true,
    readmePlaceholders: 0,
  }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
