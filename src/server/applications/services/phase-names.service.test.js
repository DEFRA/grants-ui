import { beforeEach, expect, it, vi } from 'vitest'
import { readPhaseNames } from './phase-names.service.js'
import { fetchLatestDefinitionFromApi } from '../../common/helpers/state/fetch-saved-state-helper.js'
import { log, LogCodes } from '../../common/helpers/logging/log.js'
import { logHandledError } from '../../common/helpers/logging/handled-error.js'

vi.mock('../../common/helpers/state/fetch-saved-state-helper.js', () => ({ fetchLatestDefinitionFromApi: vi.fn() }))
vi.mock('../../common/helpers/logging/log.js', async () => {
  const { mockLogHelper } = await import('~/src/__mocks__')
  return mockLogHelper()
})
vi.mock('../../common/helpers/logging/handled-error.js', () => ({ logHandledError: vi.fn() }))

const request = { params: { slug: 'test-grant' } }
const definitions = {
  claim: { phaseCode: 'claim', major: 1, definition: { name: 'Test grant claim', metadata: { shortName: 'Claim' } } },
  review: { phaseCode: 'review', major: 1, definition: { name: 'Annual review', metadata: {} } }
}

beforeEach(() => {
  vi.clearAllMocks()
  fetchLatestDefinitionFromApi.mockImplementation(async (_grantCode, { phaseCode }) => definitions[phaseCode] ?? null)
})

it("names each phase by its definition's short name, else its name, reading each distinct phase once", async () => {
  const names = await readPhaseNames(request, 'test-grant', ['claim', 'review', 'claim'])

  expect(names).toEqual(
    new Map([
      ['claim', 'Claim'],
      ['review', 'Annual review']
    ])
  )
  expect(fetchLatestDefinitionFromApi).toHaveBeenCalledTimes(2)
  expect(fetchLatestDefinitionFromApi).toHaveBeenCalledWith('test-grant', { phaseCode: 'claim' })
  expect(fetchLatestDefinitionFromApi).toHaveBeenCalledWith('test-grant', { phaseCode: 'review' })
  expect(log).not.toHaveBeenCalled()
})

it('starts every read before waiting for any of them', async () => {
  const pending = []
  fetchLatestDefinitionFromApi.mockImplementation(
    (_grantCode, { phaseCode }) => new Promise((resolve) => pending.push(() => resolve(definitions[phaseCode])))
  )

  const names = readPhaseNames(request, 'test-grant', ['claim', 'review'])

  expect(fetchLatestDefinitionFromApi).toHaveBeenCalledTimes(2)
  pending.forEach((resolve) => resolve())
  expect((await names).size).toBe(2)
})

it('reads nothing when no phase needs a name', async () => {
  const names = await readPhaseNames(request, 'test-grant', [])

  expect(names.size).toBe(0)
  expect(fetchLatestDefinitionFromApi).not.toHaveBeenCalled()
})

it.each([
  ['no active definition', null, 'No active definition'],
  ['a definition without content', { phaseCode: 'claim', major: 1 }, 'Definition has no content']
])('names a phase with %s by its phase code, and says so once', async (_, document, reason) => {
  fetchLatestDefinitionFromApi.mockResolvedValue(document)

  const names = await readPhaseNames(request, 'test-grant', ['claim', 'claim'])

  expect(names).toEqual(new Map([['claim', 'claim']]))
  expect(log).toHaveBeenCalledExactlyOnceWith(
    LogCodes.APPLICATIONS.PHASE_DEFINITION_UNAVAILABLE,
    { grantCode: 'test-grant', phaseCode: 'claim', errorMessage: reason },
    request
  )
})

it('names a phase whose definition has no name by its phase code', async () => {
  fetchLatestDefinitionFromApi.mockResolvedValue({ phaseCode: 'claim', definition: { metadata: {} } })

  const names = await readPhaseNames(request, 'test-grant', ['claim'])

  expect(names).toEqual(new Map([['claim', 'claim']]))
})

it('names a phase whose definition failed to load by its phase code, and logs the failure', async () => {
  const error = new Error('Failed to fetch grant definition: 503')
  fetchLatestDefinitionFromApi.mockImplementation(async (_grantCode, { phaseCode }) => {
    if (phaseCode === 'review') {
      throw error
    }
    return definitions[phaseCode]
  })

  const names = await readPhaseNames(request, 'test-grant', ['claim', 'review'])

  expect(names).toEqual(
    new Map([
      ['claim', 'Claim'],
      ['review', 'review']
    ])
  )
  expect(logHandledError).toHaveBeenCalledExactlyOnceWith(error, request, {
    fallbackCode: LogCodes.APPLICATIONS.PHASE_DEFINITION_UNAVAILABLE,
    fallbackDetails: { grantCode: 'test-grant', phaseCode: 'review' }
  })
})
