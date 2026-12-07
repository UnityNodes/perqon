// "Add to calendar": an .ics file for the exercise window (from expiry, for the on-chain window length),
// served as a data: URL so nothing leaves the browser.
import { timeET } from './format.js';
const stamp = (ts) => new Date(ts * 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export function icsHref({ title, start, end, description = '', url = '' }) {
  const uid = `${start}-${Math.random().toString(36).slice(2)}@perqon`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Perqon//Exercise window//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${stamp(Math.floor(Date.now() / 1000))}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(end)}`,
    `SUMMARY:${title.replace(/[,;]/g, ' ')}`,
    description ? `DESCRIPTION:${description.replace(/[,;]/g, ' ').replace(/\n/g, '\\n')}` : '',
    url ? `URL:${url}` : '',
    'BEGIN:VALARM',
    'TRIGGER:-PT15M',
    'ACTION:DISPLAY',
    'DESCRIPTION:Exercise window opens in 15 minutes',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].filter(Boolean);
  return 'data:text/calendar;charset=utf-8,' + encodeURIComponent(lines.join('\r\n'));
}

/** <a> markup for an exercise window calendar entry. */
export function calendarLink({ label, expiryTs, windowS = 1800, what }) {
  const href = icsHref({
    title: `Perqon exercise window: ${what}`,
    start: expiryTs,
    end: expiryTs + windowS,
    description: `Exercise ${what} on Perqon between ${timeET(expiryTs)} and ${timeET(expiryTs + windowS)} or it expires.`,
    url: typeof location !== 'undefined' ? `${location.origin}/portfolio` : '',
  });
  return `<a class="btn btn-quiet" href="${href}" download="perqon-exercise-window.ics">${label || 'Add to calendar'}</a>`;
}
