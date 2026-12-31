const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const PLACEHOLDER = /\{\{([^{}]+)\}\}/g;
const DATE = /^date:([+-]\d+):(.+)$/;
const pad = (n) => String(n).padStart(2, '0');

export function formatDate(date, format) {
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const parts = {
    YYYY: date.getUTCFullYear(),
    MMMM: MONTHS[month],
    MMM: MONTHS[month].slice(0, 3),
    MM: pad(month + 1),
    M: month + 1,
    DD: pad(day),
    D: day,
  };
  return format.replace(/YYYY|MMMM|MMM|MM|M|DD|D/g, (token) => parts[token]);
}

export function fillText(text, { now }) {
  return String(text).replace(PLACEHOLDER, (_, body) => {
    const [, days, format] = DATE.exec(body.trim()) ?? [];
    if (!format) throw new Error(`placeholder {{${body.trim()}}} has no value`);
    const at = new Date(now.getTime());
    at.setUTCDate(at.getUTCDate() + Number(days));
    return formatDate(at, format);
  });
}
