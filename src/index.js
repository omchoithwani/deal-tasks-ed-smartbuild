import 'dotenv/config';
import {
  getWeekRange,
  getTasksDueThisWeek,
  getAssociatedDealId,
  getDealDetails,
  getAssociatedContact,
  getRelevantNote,
  getOwnerName,
  getContactActivity,
  sleep,
} from './hubspot.js';
import { buildHistory } from './history.js';
import { buildHtml, buildText } from './template.js';
import { sendDigest } from './email.js';

const PROPOSAL_PROPERTY = process.env.HUBSPOT_PROPOSAL_PROPERTY || 'proposal_submission_date';
const SALESPERSON_PROPERTY = process.env.HUBSPOT_SALESPERSON_PROPERTY;
const PORTAL_ID = process.env.HUBSPOT_PORTAL_ID;

function dateLabel(d) {
  // start/end are UTC midnight/end-of-day for the intended calendar date, so format in UTC.
  // Formatting in America/New_York shifted the label back a day (Monday showed as Sunday).
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

async function main() {
  const { start, end } = getWeekRange();
  const isCustomRange = !!(process.env.DATE_FROM && process.env.DATE_TO);
  const label = isCustomRange ? `${dateLabel(start)} – ${dateLabel(end)}` : dateLabel(start);
  console.log(`Fetching tasks due week of ${label}...`);

  const tasks = await getTasksDueThisWeek();
  console.log(`Found ${tasks.length} task(s).`);

  const taskRecords = [];

  for (const task of tasks) {
    const taskId = task.id;
    const dealId = await getAssociatedDealId(taskId);

    if (!dealId) {
      console.log(`  Task ${taskId} has no associated deal — skipping.`);
      continue;
    }

    const [dealProps, contact, notes] = await Promise.all([
      getDealDetails(dealId),
      getAssociatedContact(dealId),
      getRelevantNote(dealId),
    ]);
    const dealOwner = await getOwnerName(dealProps.hubspot_owner_id);
    const activity = await getContactActivity(contact?.id);
    const history = activity
      ? buildHistory({ ...activity, latestEdNoteId: notes.edNote?.id ?? null, includeEmails: true })
      : null;
    console.log(`    History: ${history ? JSON.stringify(history) : 'none (no contact)'}`);

    console.log(`  Deal: ${dealProps.dealname} (${dealId})`);
    if (notes.latestNote) {
      console.log(`    Latest note date: ${notes.latestNote.date} | by: ${notes.latestNote.addedBy} | preview: ${String(notes.latestNote.body ?? '').slice(0, 80)}`);
    } else {
      console.log(`    Latest note: none`);
    }
    if (notes.edNote) {
      console.log(`    Ed's note date:   ${notes.edNote.date} | by: ${notes.edNote.addedBy} | preview: ${String(notes.edNote.body ?? '').slice(0, 80)}`);
    } else {
      console.log(`    Ed's note: none`);
    }

    taskRecords.push({
      task: {
        subject: task.properties.hs_task_subject,
        status: task.properties.hs_task_status,
        dueDate: task.properties.hs_timestamp,
        url: PORTAL_ID ? `https://app.hubspot.com/tasks/${PORTAL_ID}/view/all/task/${task.id}` : null,
      },
      deal: {
        dealname: dealProps.dealname,
        dealOwner,
        salesperson: SALESPERSON_PROPERTY ? (dealProps[SALESPERSON_PROPERTY] ?? null) : null,
        contactName: contact?.name ?? null,
        companyName: dealProps.account_company_name,
        description: dealProps.description,
        amount: dealProps.amount,
        proposalSubmitted: dealProps[PROPOSAL_PROPERTY],
      },
      notes,
      history,
    });

    // Proactive rate-limit buffer: ~14 API calls per task, 300ms gap keeps us
    // well under HubSpot's 100 requests/10s limit.
    await sleep(500);
  }

  if (taskRecords.length === 0) {
    console.log('No deal-associated tasks found. Skipping email.');
    return;
  }

  const subject = `Weekly Task Digest \u2013 Week of ${label}`;
  const html = buildHtml(taskRecords, label);
  const text = buildText(taskRecords, label);

  if (process.env.DRY_RUN === 'true') {
    const { writeFileSync } = await import('node:fs');
    writeFileSync('digest-preview.html', html);
    writeFileSync('digest-preview.txt', text);
    console.log('DRY_RUN: wrote digest-preview.html and digest-preview.txt, no email sent.');
    return;
  }

  await sendDigest(subject, html, text);
  console.log('Done.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
