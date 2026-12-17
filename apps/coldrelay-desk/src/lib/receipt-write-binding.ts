type PlainRecord = Record<string, unknown>;

function record(value: unknown): PlainRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as PlainRecord
    : null;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function receiptContext(receipt: unknown) {
  const payload = record(record(receipt)?.payload);
  const plan = record(payload?.coalitionPlan);
  const exactPrices = record(payload?.exactPrices);
  const allocations = plan?.allocations;
  if (!payload || !plan || !exactPrices || !Array.isArray(allocations)) return null;
  return { payload, plan, exactPrices, allocations };
}

/**
 * Bind a persisted peer write to the signed receipt's plan and prices.
 *
 * `args.expectedVersion` is intentionally NOT receipt-bound: it tracks the peer's
 * local version and is advanced on unconfirmed siblings after a same-receipt hold
 * is confirmed. The peer itself rejects stale versions, so the UI claim about
 * tamper detection covers only the fields checked below.
 */
function holdMatchesAllocation(write: PlainRecord, allocationValue: unknown, mandateHash: unknown): boolean {
  const allocation = record(allocationValue);
  const args = record(write.args);
  if (!allocation || !args) return false;
  if (
    typeof allocation.hubId !== 'string'
    || typeof allocation.lotId !== 'string'
    || !Number.isInteger(allocation.units)
    || (allocation.units as number) <= 0
    || typeof allocation.agreedUnitPrice !== 'number'
    || !Number.isFinite(allocation.agreedUnitPrice)
  ) return false;

  const expectedTotal = round2(allocation.units as number * allocation.agreedUnitPrice);
  return write.action === 'place_lot_hold'
    && write.peerRole === allocation.hubId
    && args.lotId === allocation.lotId
    && args.units === allocation.units
    && args.agreedUnitPrice === allocation.agreedUnitPrice
    && args.mandateHash === mandateHash
    && typeof args.expectedTotalUsd === 'number'
    && Number.isFinite(args.expectedTotalUsd)
    && Math.abs(args.expectedTotalUsd - expectedTotal) <= 1e-9
    && write.request === `${allocation.units}x ${allocation.lotId}`
    && Number.isInteger(args.expectedVersion)
    && (args.expectedVersion as number) >= 0;
}

function dispatchMatchesReceipt(write: PlainRecord, plan: PlainRecord, exactPrices: PlainRecord, mandateHash: unknown): boolean {
  const args = record(write.args);
  if (!args || typeof plan.legId !== 'string' || typeof exactPrices.agreedFreightUsd !== 'number') return false;
  return write.action === 'book_cold_dispatch'
    && write.peerRole === 'cryoroute'
    && args.legId === plan.legId
    && args.agreedFreightUsd === exactPrices.agreedFreightUsd
    && args.expectedTotalUsd === exactPrices.agreedFreightUsd
    && args.mandateHash === mandateHash
    && write.request === `dispatch ${plan.legId}`
    && Number.isInteger(args.expectedVersion)
    && (args.expectedVersion as number) >= 0;
}

export function writeMatchesReceipt(writeValue: unknown, receipt: unknown): boolean {
  const context = receiptContext(receipt);
  const write = record(writeValue);
  if (!context || !write) return false;
  if (write.action === 'place_lot_hold') {
    return context.allocations.some((allocation) => holdMatchesAllocation(write, allocation, context.payload.mandateHash));
  }
  return write.action === 'book_cold_dispatch'
    && dispatchMatchesReceipt(write, context.plan, context.exactPrices, context.payload.mandateHash);
}

export function writesMatchReceipt(writesValue: unknown, receipt: unknown): boolean {
  const context = receiptContext(receipt);
  if (!context || !Array.isArray(writesValue) || writesValue.length !== context.allocations.length + 1) return false;
  const writes = writesValue.map(record);
  if (writes.some((write) => !write)) return false;

  const validWrites = writes as PlainRecord[];
  const holds = validWrites.filter((write) => write.action === 'place_lot_hold');
  const dispatches = validWrites.filter((write) => write.action === 'book_cold_dispatch');
  if (holds.length !== context.allocations.length || dispatches.length !== 1) return false;
  if (!validWrites.every((write) => writeMatchesReceipt(write, receipt))) return false;

  return context.allocations.every((allocation) =>
    holds.filter((write) => holdMatchesAllocation(write, allocation, context.payload.mandateHash)).length === 1,
  );
}