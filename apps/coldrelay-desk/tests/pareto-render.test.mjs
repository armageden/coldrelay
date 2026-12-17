import test from 'node:test';
import assert from 'node:assert/strict';

import { PARETO_RENDER_LIMITS, selectRenderedCandidateIds } from '../src/components/pareto-chart.ts';

test('Pareto render selection stays bounded while preserving primary and selected candidates', () => {
  const candidates = Array.from({ length: 250 }, (_, index) => ({ coalitionId: `c${index}` }));
  const ids = selectRenderedCandidateIds(candidates, ['c249', 'c200']);
  assert.equal(ids.size, PARETO_RENDER_LIMITS.maxDots);
  assert.ok(ids.has('c249'));
  assert.ok(ids.has('c200'));
  assert.ok(ids.has('c0'));

  const small = candidates.slice(0, 30);
  assert.equal(selectRenderedCandidateIds(small, ['c0']).size, 30, 'small frontiers render every candidate');
});
