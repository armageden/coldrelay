// Display formatting shared by the desk workbench components.

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** One money format across the workbench: grouped dollars, always two decimals. */
export function formatUsd(value: number): string {
  return usd.format(value);
}

/** Render the mandate temperature band with proper dashes and units. */
export function formatBand(band: string | undefined): string {
  if (band === '2-8C') return '2–8 °C';
  if (band === '-20C') return '−20 °C';
  return band ?? '';
}
