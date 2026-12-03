import { insertEvent, lockApplication } from './applications.js'
import { HttpError, withTransaction } from './tx.js'

export const STAGES = ['applied', 'screening', 'interview', 'offer', 'hired']

export const label = (stage) => stage[0].toUpperCase() + stage.slice(1)

export function nextStage(stage) {
  return STAGES[STAGES.indexOf(stage) + 1] ?? null
}

// Shared by all three actions: an application of an archived opening is frozen,
// and the locked row guarantees nobody changes it between this check and our UPDATE.
function assertOpeningActive(app) {
  if (app.opening_archived_at) {
    throw new HttpError(409, 'OPENING_ARCHIVED', 'This job opening is archived. Restore the opening before changing its applications.')
  }
}

// The single implementation of "change stage". pickTarget(app) chooses the target from the locked row:
//   moveToStage        -> the stage the caller asked for (must be exactly the next one)
//   advanceApplication -> always the next stage (used by bulk advance)
// Both go through the same checks below, so a skip can never get past either of them.
// Every refusal is a 409 with a message saying why; nothing is written when refused.
function changeStage(applicationId, actorId, pickTarget) {
  return withTransaction(async (client) => {
    const app = await lockApplication(client, applicationId)
    assertOpeningActive(app)
    if (app.rejected_at) {
      throw new HttpError(409, 'REJECTED', 'This application is rejected. Reinstate it before moving it to another stage.')
    }
    const toStage = pickTarget(app)

    const from = STAGES.indexOf(app.stage)
    const to = STAGES.indexOf(toStage)
    if (to === from) {
      throw new HttpError(409, 'ALREADY_IN_STAGE', `This application is already in ${label(app.stage)}.`)
    }
    if (to < from) {
      throw new HttpError(409, 'BACKWARDS', `Cannot move backwards from ${label(app.stage)} to ${label(toStage)}. Stages only move forward.`)
    }
    if (to > from + 1) {
      throw new HttpError(409, 'SKIPPED_STAGE', `Cannot skip from ${label(app.stage)} to ${label(toStage)}. The next stage is ${label(nextStage(app.stage))}.`)
    }

    // clock_timestamp() (not now()) is read after the lock is held, so timestamps follow the real order of changes.
    const { rows } = await client.query(
      `UPDATE applications SET stage = $2, stage_entered_at = clock_timestamp() WHERE id = $1 RETURNING *`,
      [applicationId, toStage],
    )
    await insertEvent(client, {
      applicationId, actorId, type: 'stage_changed', fromStage: app.stage, toStage, createdAt: rows[0].stage_entered_at,
    })
    return rows[0]
  })
}

export const moveToStage = (applicationId, toStage, actorId) => changeStage(applicationId, actorId, () => toStage)

export const advanceApplication = (applicationId, actorId) =>
  changeStage(applicationId, actorId, (app) => {
    const next = nextStage(app.stage)
    if (!next) throw new HttpError(409, 'FINAL_STAGE', `This application is already in ${label(app.stage)}, the final stage.`)
    return next
  })

// Rejection works from every stage (including Hired). The stage column is left alone,
// so the exact stage is remembered by construction; the event also records it.
export function rejectApplication(applicationId, actorId) {
  return withTransaction(async (client) => {
    const app = await lockApplication(client, applicationId)
    assertOpeningActive(app)
    if (app.rejected_at) throw new HttpError(409, 'ALREADY_REJECTED', 'This application is already rejected.')

    const { rows } = await client.query(
      `UPDATE applications SET rejected_at = clock_timestamp() WHERE id = $1 RETURNING *`,
      [applicationId],
    )
    await insertEvent(client, {
      applicationId, actorId, type: 'rejected', fromStage: app.stage, createdAt: rows[0].rejected_at,
    })
    return rows[0]
  })
}

// Reinstating restores the exact stage (it was never changed) and restarts the stall clock.
export function reinstateApplication(applicationId, actorId) {
  return withTransaction(async (client) => {
    const app = await lockApplication(client, applicationId)
    assertOpeningActive(app)
    if (!app.rejected_at) throw new HttpError(409, 'NOT_REJECTED', 'This application is not rejected.')

    const { rows } = await client.query(
      `UPDATE applications SET rejected_at = NULL, stage_entered_at = clock_timestamp() WHERE id = $1 RETURNING *`,
      [applicationId],
    )
    await insertEvent(client, {
      applicationId, actorId, type: 'reinstated', toStage: app.stage, createdAt: rows[0].stage_entered_at,
    })
    return rows[0]
  })
}
