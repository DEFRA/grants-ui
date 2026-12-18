import { describe, expect, test, vi, beforeEach } from 'vitest'
import { applicationDeletedRedirect } from './redirects/application-deleted-redirect.js'
import { resolveApplicationWindowClosedPath } from './redirects/application-window-closed-redirect.js'
import { formsRequestPipeline } from './forms-request-pipeline.js'
import { enforcePagePermission } from './permissions/enforce-page-permission.js'
import { formsStatusRedirect } from './redirects/forms-status-redirect.js'
import { enableRepeatTaskContext } from '~/src/server/task-list/repeat-task-context.js'
import { enableRepeatPageItemNames } from '../repeater/repeat-page-item-names.js'
import { enableRepeatNumberFormatting } from '../repeater/repeat-page-number-formatting.js'
import { enableMultiPageRepeat } from '../repeater/multi-page-repeat.js'
import { enableEmptyRepeatList } from '../repeater/repeat-page-empty-list.js'

vi.mock('../repeater/repeat-page-item-names.js', () => ({
  enableRepeatPageItemNames: vi.fn()
}))

vi.mock('../repeater/repeat-page-number-formatting.js', () => ({
  enableRepeatNumberFormatting: vi.fn()
}))

vi.mock('../repeater/multi-page-repeat.js', () => ({
  enableMultiPageRepeat: vi.fn()
}))

vi.mock('../repeater/repeat-page-empty-list.js', () => ({
  enableEmptyRepeatList: vi.fn()
}))

vi.mock('~/src/server/task-list/repeat-task-context.js', () => ({
  enableRepeatTaskContext: vi.fn()
}))

vi.mock('./redirects/application-deleted-redirect.js', () => ({
  applicationDeletedRedirect: vi.fn()
}))

vi.mock('./redirects/application-window-closed-redirect.js', () => ({
  resolveApplicationWindowClosedPath: vi.fn()
}))

vi.mock('./permissions/enforce-page-permission.js', () => ({
  enforcePagePermission: vi.fn()
}))

vi.mock('~/src/server/common/request-pipeline/redirects/forms-status-redirect.js', () => ({
  formsStatusRedirect: vi.fn()
}))

describe('formsRequestPipeline', () => {
  const request = /** @type {any} */ ({ app: {} })
  const context = /** @type {any} */ ({})

  const h = {
    continue: Symbol('continue'),
    redirect: vi.fn()
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(applicationDeletedRedirect).mockResolvedValue(h.continue)
    vi.mocked(resolveApplicationWindowClosedPath).mockReturnValue(null)
  })

  test('returns deleted redirect when applicationDeletedRedirect does not continue', async () => {
    const redirectResponse = { statusCode: 302 }
    vi.mocked(applicationDeletedRedirect).mockResolvedValue(redirectResponse)

    const result = await formsRequestPipeline(request, h, context)

    expect(applicationDeletedRedirect).toHaveBeenCalledWith(request, h, context)

    expect(resolveApplicationWindowClosedPath).not.toHaveBeenCalled()
    expect(formsStatusRedirect).not.toHaveBeenCalled()
    expect(enforcePagePermission).not.toHaveBeenCalled()
    expect(enableRepeatTaskContext).not.toHaveBeenCalled()
    expect(enableRepeatPageItemNames).not.toHaveBeenCalled()
    expect(result).toBe(redirectResponse)
  })

  test('redirects to the window closed path when resolveApplicationWindowClosedPath returns one', async () => {
    const redirectResponse = { statusCode: 302 }
    h.redirect.mockReturnValueOnce({ takeover: () => redirectResponse })
    vi.mocked(resolveApplicationWindowClosedPath).mockReturnValue('/test-grant/application-window-closed')

    const result = await formsRequestPipeline(request, h, context)

    expect(resolveApplicationWindowClosedPath).toHaveBeenCalledWith(request, context)
    expect(h.redirect).toHaveBeenCalledWith('/test-grant/application-window-closed')
    expect(formsStatusRedirect).not.toHaveBeenCalled()
    expect(enforcePagePermission).not.toHaveBeenCalled()
    expect(result).toBe(redirectResponse)
  })

  test('calls status redirect once the earlier pipeline steps continue', async () => {
    vi.mocked(formsStatusRedirect).mockResolvedValue({ statusCode: 302 })

    await formsRequestPipeline(request, h, context)

    expect(applicationDeletedRedirect).toHaveBeenCalledWith(request, h, context)
    expect(resolveApplicationWindowClosedPath).toHaveBeenCalledWith(request, context)
    expect(formsStatusRedirect).toHaveBeenCalledWith(request, h, context)
  })

  test('returns redirect result when status redirect does not continue', async () => {
    const redirectResponse = {
      statusCode: 302
    }
    vi.mocked(formsStatusRedirect).mockResolvedValue(redirectResponse)

    const result = await formsRequestPipeline(request, h, context)

    expect(formsStatusRedirect).toHaveBeenCalledWith(request, h, context)
    expect(enforcePagePermission).not.toHaveBeenCalled()
    expect(result).toBe(redirectResponse)
  })

  test('enforces permissions after status redirect continues', async () => {
    const forbiddenResponse = {
      statusCode: 403
    }

    vi.mocked(formsStatusRedirect).mockResolvedValue(h.continue)
    vi.mocked(enforcePagePermission).mockResolvedValue(forbiddenResponse)

    const result = await formsRequestPipeline(request, h, context)

    expect(formsStatusRedirect).toHaveBeenCalledWith(request, h, context)
    expect(enforcePagePermission).toHaveBeenCalledWith(request, h, context)
    expect(result).toBe(forbiddenResponse)
    expect(enableRepeatTaskContext).not.toHaveBeenCalled()
    expect(enableRepeatPageItemNames).not.toHaveBeenCalled()
  })

  test('enables repeat task context after permissions allow the resolved page', async () => {
    vi.mocked(formsStatusRedirect).mockResolvedValue(h.continue)
    vi.mocked(enforcePagePermission).mockResolvedValue(h.continue)

    const result = await formsRequestPipeline(request, h, context)

    expect(enableRepeatTaskContext).toHaveBeenCalledExactlyOnceWith(request)
    expect(enableRepeatPageItemNames).toHaveBeenCalledExactlyOnceWith(request)
    expect(enforcePagePermission).toHaveBeenCalledBefore(vi.mocked(enableRepeatPageItemNames))
    expect(enableRepeatPageItemNames).toHaveBeenCalledBefore(vi.mocked(enableRepeatTaskContext))
    expect(enforcePagePermission).toHaveBeenCalledBefore(vi.mocked(enableRepeatTaskContext))
    expect(result).toBe(h.continue)
  })

  test('adds item page behaviour to a repeat page after its other additions, which it wraps', async () => {
    vi.mocked(formsStatusRedirect).mockResolvedValue(h.continue)
    vi.mocked(enforcePagePermission).mockResolvedValue(h.continue)

    await formsRequestPipeline(request, h, context)

    expect(enableMultiPageRepeat).toHaveBeenCalledExactlyOnceWith(request)
    expect(enableRepeatPageItemNames).toHaveBeenCalledBefore(vi.mocked(enableMultiPageRepeat))
    expect(enableRepeatNumberFormatting).toHaveBeenCalledBefore(vi.mocked(enableMultiPageRepeat))
    expect(enableRepeatTaskContext).toHaveBeenCalledBefore(vi.mocked(enableMultiPageRepeat))
  })

  test('lets a repeat list be emptied before its other additions, which wrap it', async () => {
    vi.mocked(formsStatusRedirect).mockResolvedValue(h.continue)
    vi.mocked(enforcePagePermission).mockResolvedValue(h.continue)

    await formsRequestPipeline(request, h, context)

    expect(enableEmptyRepeatList).toHaveBeenCalledExactlyOnceWith(request)
    expect(enableEmptyRepeatList).toHaveBeenCalledBefore(vi.mocked(enableRepeatPageItemNames))
    expect(enableEmptyRepeatList).toHaveBeenCalledBefore(vi.mocked(enableRepeatTaskContext))
    expect(enableEmptyRepeatList).toHaveBeenCalledBefore(vi.mocked(enableMultiPageRepeat))
  })
})
