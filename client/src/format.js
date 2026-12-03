export const STAGES = ['applied', 'screening', 'interview', 'offer', 'hired']
export const label = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '')

// One fixed format on every machine ("2 Dec 2026"), not the browser's locale.
// date/dateTime show the viewer's local time; dateUTC is for boundaries the server counts in UTC.
const DATE = { day: 'numeric', month: 'short', year: 'numeric' }
const fixSept = (text) => text.replace('Sept', 'Sep') // some engines print "Sept", which breaks the 3-letter pattern
export const date = (iso) => fixSept(new Date(iso).toLocaleDateString('en-GB', DATE))
export const dateUTC = (iso) => fixSept(new Date(iso).toLocaleDateString('en-GB', { ...DATE, timeZone: 'UTC' }))
// no seconds: "2 Dec 2026, 17:50"
export const dateTime = (iso) => fixSept(new Date(iso).toLocaleString('en-GB', { ...DATE, hour: '2-digit', minute: '2-digit', hour12: false }))

// Interview events keep their times as ISO text; show them in the viewer's local time.
const localize = (text) => text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (iso) => dateTime(iso))

// Sentence for one timeline event (the server sends the facts, the page words them).
export function describeEvent(e) {
  switch (e.event_type) {
    case 'created': return `Application created in ${label(e.to_stage)}`
    case 'stage_changed': return `Stage changed: ${label(e.from_stage)} → ${label(e.to_stage)}`
    case 'rejected': return `Rejected (was in ${label(e.from_stage)})`
    case 'reinstated': return `Reinstated to ${label(e.to_stage)}`
    case 'feedback': return `Feedback: ${e.body}`
    case 'details_updated': return e.body
    case 'panel_assigned': return `Added ${e.subject_name} to the interview panel`
    case 'panel_unassigned': return `Removed ${e.subject_name} from the interview panel`
    case 'interview_scheduled':
    case 'interview_rescheduled':
    case 'interview_cancelled': return `${localize(e.body)} (interviewer: ${e.subject_name})`
    default: return e.event_type
  }
}
