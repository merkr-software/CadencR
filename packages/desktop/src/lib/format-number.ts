const numbers = new Map<string, Intl.NumberFormat>();
const paddedNumbers = new Map<string, Intl.NumberFormat>();

export function formatExactNumber(
  value: number,
  locale: string,
  minimumIntegerDigits: 1 | 2 = 1,
): string {
  const formats = minimumIntegerDigits === 2 ? paddedNumbers : numbers;
  let formatter = formats.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { minimumIntegerDigits });
    formats.set(locale, formatter);
  }
  return formatter.format(value);
}

const percentFormats = new Map<string, Intl.NumberFormat>();

/** A ratio of 1 represents 100% in every display. */
export function formatPercent(ratio: number, locale: string): string {
  let format = percentFormats.get(locale);
  if (!format) {
    format = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
    percentFormats.set(locale, format);
  }
  return format.format(ratio);
}

const chartFormats = new Map<string, Intl.NumberFormat>();

function chartRounding(value: number): Intl.NumberFormatOptions {
  if (Number.isInteger(value)) return { maximumFractionDigits: 0 };
  const magnitude = Math.abs(value);
  if (magnitude >= 100) return { maximumFractionDigits: 1 };
  if (magnitude >= 1) return { maximumFractionDigits: 2 };
  return { maximumSignificantDigits: 3 };
}

/**
 * Grouped from five integer digits only, so values that are labels rather
 * than quantities (a year, a PR number: `2024`, `4603`) read as written.
 */
function chartFormatOptions(value: number): Intl.NumberFormatOptions {
  return { ...chartRounding(value), useGrouping: "min2" };
}

/**
 * A chart value for reading (tooltips): grouped from five digits, and rounded by magnitude —
 * integers whole, one decimal from 100, two from 1, three significant digits
 * below. Non-finite values read as their name.
 */
export function formatChartNumber(value: number, locale: string): string {
  if (!Number.isFinite(value)) return String(value);
  const options = chartFormatOptions(value);
  const key = `${locale}\n${JSON.stringify(options)}`;
  let format = chartFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, options);
    chartFormats.set(key, format);
  }
  return format.format(value);
}
