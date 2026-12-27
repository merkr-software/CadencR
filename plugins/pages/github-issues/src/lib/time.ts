const FORMAT = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["week", 604_800],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

export function ago(date: string): string {
  const seconds = (Date.parse(date) - Date.now()) / 1000;
  if (Number.isNaN(seconds)) return "";
  const unit = UNITS.find(([, size]) => Math.abs(seconds) >= size);
  return unit ? FORMAT.format(Math.round(seconds / unit[1]), unit[0]) : "just now";
}

const EXACT = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

export function exactly(date: string): string {
  const time = Date.parse(date);
  return Number.isNaN(time) ? "" : EXACT.format(time);
}
