import { STATE_NOT_YET_VALIDATED } from '@defra/forms-engine-plugin'
import { checkSaveAndExitRepeater } from '@defra/forms-engine-plugin/engine/pageControllers/helpers/state.js'
import { ApplicationStatus } from '../common/constants/application-status.js'

const deferredDrafts = new WeakMap()

/**
 * @param {import('@defra/forms-engine-plugin/engine/models/index.js').FormModel} model
 * @param {FormSubmissionState} state
 */
export function getRepeatTaskResume(model, state) {
  // The engine helper uses only state but declares the full context type.
  const resumeUrl = checkSaveAndExitRepeater(/** @type {FormContext} */ ({ state }), model)
  if (!resumeUrl) {
    return undefined
  }

  const repeatPath = resumeUrl.slice(model.basePath.length + 1, resumeUrl.lastIndexOf('/'))
  const page = model.pageDefMap.get(repeatPath)
  return page?.section ? { page, resumeUrl } : undefined
}

/**
 * @param {object} request
 * @param {FormSubmissionState} state
 */
export function deferRepeatTaskResume(request, state) {
  deferredDrafts.set(request, {
    referenceNumber: state.$$__referenceNumber,
    draft: state[STATE_NOT_YET_VALIDATED]
  })
  const contextState = { ...state }
  // eslint-disable-next-line sonarjs/no-undefined-assignment -- An own property set to undefined defers repeat resume and lets persistence restore the draft.
  contextState[STATE_NOT_YET_VALIDATED] = undefined
  return contextState
}

/**
 * Carry a deferred repeat draft through a save of another page in the same application.
 * @param {object} request
 * @param {FormSubmissionState} state
 */
export function preserveDeferredRepeatDraft(request, state) {
  const deferred = deferredDrafts.get(request)
  if (
    deferred &&
    state?.$$__referenceNumber === deferred.referenceNumber &&
    state.applicationStatus !== ApplicationStatus.SUBMITTED &&
    Object.hasOwn(state, STATE_NOT_YET_VALIDATED) &&
    state[STATE_NOT_YET_VALIDATED] === undefined
  ) {
    const stateWithDraft = { ...state }
    stateWithDraft[STATE_NOT_YET_VALIDATED] = deferred.draft
    return stateWithDraft
  }
  return state
}

/** @import { FormContext, FormSubmissionState } from '@defra/forms-engine-plugin/engine/types.js' */
