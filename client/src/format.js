export const STAGES = ['applied', 'screening', 'interview', 'offer', 'hired']
export const label = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '')
export const date = (iso) => new Date(iso).toLocaleDateString()
export const dateTime = (iso) => new Date(iso).toLocaleString()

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
