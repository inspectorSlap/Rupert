// How a file can format a date or work out a day by itself instead of going through agents/local-time.ts, and what to use.
// Read by agents/life/test/one-clock.test.ts.
const BY_HAND = [
  [/\.toLocale(Date|Time)String\(|Intl\.DateTimeFormat|\.toDateString\(/, 'formats a date: use sayWhen'],
  [/\.toLocaleString\([^;]*?(timeZone|weekday|month|hour|dateStyle|timeStyle)/, 'formats a date: use sayWhen'],
  [/\.(get|set)(UTC)?(FullYear|Month|Date|Day|Hours|Minutes)\(/, "reads the server's clock: use clockOf, localDay or addDays"],
  [/toISOString\(\)\s*\.(slice|split|substr|substring)\(/, 'cuts a day out of a UTC time: use localDay'],
  [/([aA]t|[iI]so|[tT]imestamp|Date)\)?\??\.slice\(0, ?1\d\)/, 'cuts a day out of a UTC time: use localDay'],
  [/T(00|12):00(:00)?(\.000)?Z`/, 'makes a day in UTC: use startOfDay, addDays or weekdayOf'],
  [/DateTime\.(now|local|utc)\(\)/, "reads the server's clock: use localDay"],
];

/** What a file does by hand, comments aside. */
exports.datesByHand = (text) => {
  const code = text.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/[^\n]*/g, '$1');
  return BY_HAND.filter(([pattern]) => pattern.test(code)).map(([, why]) => why);
};
