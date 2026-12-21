// Builds the short "History" block shown under each task: follow ups, calls and
// meetings, source and how we met. Pure functions only, so it can be tested
// without HubSpot.

const ED_NOTE = /ed'?s\s*(call\s*)?notes?/i;
// Words that mark a note as an intro story rather than a to-do ("PREP EMAIL", "2 MONTHS CHECK IN").
const STORY = /\b(met|nice (guy|guys|woman|lady|person|people)|knows|referr(al|ed)|intro(duced|duction)?|gave us a lead|conference|lunch|coffee|babson)\b/i;
// Lead Type values that aren't a source (cleanup tags from imports).
const NOT_A_SOURCE = /invalid|update|delete/i;
const MAX_STORY_LENGTH = 220;

function stripHtml(str) {
  return String(str ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function fmt(ms) {
  return new Date(ms).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York',
  });
}

function time(raw) {
  if (!raw) return null;
  if (raw instanceof Date) return raw.getTime();
  const n = /^\d+$/.test(String(raw)) ? Number(raw) : Date.parse(raw);
  return Number.isNaN(n) ? null : n;
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * Drop the "Ed's note on 09/25 -" / "Ed's call notes:" lead-in and keep the
 * opening of the story, cut at a sentence end where possible.
 */
export function storyExcerpt(body) {
  let text = stripHtml(body)
    .replace(/^.*?ed'?s\s*(call\s*)?notes?\s*(\(?\s*(on\s*)?[\d/.-]+\s*\)?)?\s*[:\-–]?\s*/i, '')
    .trim();
  const sentences = text.split(/(?<=[.!?])\s+/);
  const first = sentences.findIndex((x) => STORY.test(x));
  if (first > 0) text = sentences.slice(first).join(' ');
  text = text.charAt(0).toUpperCase() + text.slice(1);
  if (text.length <= MAX_STORY_LENGTH) return text;
  const cut = text.slice(0, MAX_STORY_LENGTH);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '));
  return (stop > 80 ? cut.slice(0, stop + 1) : cut.replace(/\s+\S*$/, '')) + (stop > 80 ? '' : '…');
}

/**
 * @param {object} input
 * @param {Array<{properties: object}>} input.emails   HubSpot email objects
 * @param {Array<{properties: object}>} input.calls    HubSpot call objects
 * @param {Array<{properties: object}>} input.meetings HubSpot meeting objects
 * @param {Array<{id: string, properties: object, createdAt?: string}>} input.notes HubSpot note objects
 * @param {string|null} input.source     The contact's Lead Type
 * @param {string|null} input.latestEdNoteId  Ed's note already shown in the digest, so it isn't repeated
 * @param {boolean} input.includeEmails  false leaves the follow-up line out
 * @param {number} [input.now]
 * @returns {{followUps: string|null, metOrSpoke: string, source: string|null, howWeMet: string|null}}
 */
export function buildHistory({
  emails = [], calls = [], meetings = [], notes = [], source = null,
  latestEdNoteId = null, includeEmails = true, now = Date.now(),
}) {
  // Follow ups: outgoing emails vs replies
  let followUps = null;
  if (includeEmails) {
    const sent = emails
      .filter((e) => e.properties.hs_email_direction === 'EMAIL')
      .map((e) => time(e.properties.hs_timestamp)).filter(Boolean);
    const replies = emails
      .filter((e) => e.properties.hs_email_direction === 'INCOMING_EMAIL')
      .map((e) => time(e.properties.hs_timestamp)).filter(Boolean);
    if (sent.length === 0 && replies.length === 0) {
      followUps = 'No emails logged';
    } else {
      const parts = [];
      parts.push(sent.length
        ? `${plural(sent.length, 'email')} sent, the last on ${fmt(Math.max(...sent))}`
        : 'No emails sent');
      parts.push(replies.length
        ? `last reply on ${fmt(Math.max(...replies))}`
        : 'no reply logged');
      followUps = parts.join('; ');
    }
  }

  // Met or spoke: logged calls and meetings that have happened
  const callTimes = calls.map((c) => time(c.properties.hs_timestamp)).filter((t) => t && t <= now);
  const meetingTimes = meetings
    .filter((m) => !['CANCELED', 'NO_SHOW'].includes(m.properties.hs_meeting_outcome))
    .map((m) => time(m.properties.hs_meeting_start_time ?? m.properties.hs_timestamp))
    .filter((t) => t && t <= now);
  const met = [];
  if (callTimes.length) met.push(`${plural(callTimes.length, 'call')}, the last on ${fmt(Math.max(...callTimes))}`);
  if (meetingTimes.length) met.push(`${plural(meetingTimes.length, 'meeting')}, the last on ${fmt(Math.max(...meetingTimes))}`);
  const metOrSpoke = met.length ? met.join('; ') : 'No calls or meetings logged';

  // How we met: Ed's earliest note that reads like a story
  const created = (n) => time(n.createdAt ?? n.properties.hs_createdate ?? n.properties.hs_timestamp) ?? 0;
  const story = notes
    .filter((n) => ED_NOTE.test(n.properties.hs_note_body ?? ''))
    .sort((a, b) => created(a) - created(b))
    .find((n) => STORY.test(stripHtml(n.properties.hs_note_body)));
  const howWeMet = story && String(story.id) !== String(latestEdNoteId)
    ? `${storyExcerpt(story.properties.hs_note_body)} (Ed's note, ${fmt(created(story))})`
    : null;

  return {
    followUps,
    metOrSpoke,
    source: source && !NOT_A_SOURCE.test(source) ? String(source).trim() || null : null,
    howWeMet,
  };
}

/** Lines in display order, label first. */
export function historyLines(history) {
  if (!history) return [];
  return [
    history.followUps ? ['Follow ups', history.followUps] : null,
    ['Met or spoke', history.metOrSpoke],
    history.source ? ['Source', history.source] : null,
    history.howWeMet ? ['How we met', history.howWeMet] : null,
  ].filter(Boolean);
}
