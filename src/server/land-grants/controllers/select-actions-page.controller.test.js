import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  fetchActionsForParcel,
  fetchActionsWithPlannedActions,
  fetchParcels,
  validateApplication
} from '~/src/server/land-grants/services/land-grants.service.js'
import SelectActionsPageController from './select-actions-page.controller.js'
import { error, log } from '~/src/server/common/helpers/logging/log.js'
import { config } from '~/src/config/config.js'
import { getQuantityErrors, QUANTITY_ERRORS } from '~/src/shared/action-quantity-validation.js'
import { UNIT_COUNT, UNIT_HECTARES } from '~/src/shared/unit-types.js'
import {
  CMOR1,
  makeLandGrantsRequest,
  makeViewToolkit,
  mockFormatParcelImplementations,
  PARCELS_WITH_SIZE,
  stubControllerMethods,
  UPL1,
  UPL2,
  USER_CONTEXT
} from '~/src/server/land-grants/test-helpers.js'

vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', async () => {
  const { makeQuestionPageControllerMock } = await import('~/src/__mocks__')
  return makeQuestionPageControllerMock('select-actions')
})

vi.mock('~/src/server/task-list/task-list.helper.js', () => ({
  withTaskContext: (Base) => Base
}))

vi.mock('~/src/server/common/services/consolidated-view/consolidated-view.service.js', () => ({
  fetchParcelsFromDal: vi.fn().mockResolvedValue([])
}))

vi.mock('~/src/server/land-grants/services/parcel-cache.js', () => ({
  getCachedAuthParcels: vi.fn().mockReturnValue(null),
  setCachedAuthParcels: vi.fn()
}))

vi.mock('~/src/config/config.js', async () => {
  const { mockLandGrantsConfig } = await import('~/src/__mocks__')
  return mockLandGrantsConfig()
})
vi.mock('~/src/server/land-grants/services/land-grants.service.js')
vi.mock('~/src/shared/format-parcel.js')

const HECTARES_INVALID = QUANTITY_ERRORS[UNIT_HECTARES].INVALID
const HECTARES_MORE_THAN_AVAILABLE = QUANTITY_ERRORS[UNIT_HECTARES].MORE_THAN_AVAILABLE
const PONDS_INVALID = getQuantityErrors(UNIT_COUNT, 'ponds').INVALID

describe('SelectActionsPageController', () => {
  const post = () => controller.makePostRouteHandler()(mockRequest, mockContext, mockH)
  const get = () => controller.makeGetRouteHandler()(mockRequest, mockContext, mockH)

  let controller
  let mockRequest
  let mockContext
  let mockH

  const enabledLandActions = ['CMOR1', 'UPL1', 'UPL2']

  const mockActions = [
    { ...CMOR1, quantityRequired: false },
    { ...UPL1, quantityRequired: false, availability: { ...UPL1.availability, type: 'partial' } },
    { ...UPL2, quantityRequired: true, availability: { ...UPL2.availability, type: 'total' } }
  ]
  const wbd1 = {
    code: 'WBD1',
    isAvailable: true,
    description: 'Manage ponds: WBD1',
    version: '1',
    ratePerUnitGbp: 100,
    quantityRequired: true,
    availability: { unit: 'count', value: null },
    displayUnitPlural: 'ponds',
    heferRequired: true
  }

  beforeEach(() => {
    QuestionPageController.prototype.getViewModel = vi.fn().mockReturnValue({
      pageTitle: 'Select Actions',
      page: {
        model: { pages: [] },
        def: { pages: [], metadata: { tasklist: {} } }
      }
    })

    const mockModel = { def: { metadata: { tasklist: {}, enabledLandActions } }, getSection: vi.fn(), pages: [] }
    controller = stubControllerMethods(new SelectActionsPageController(mockModel, {}))
    controller.getHref = vi.fn((path) => path)

    fetchParcels.mockResolvedValue(PARCELS_WITH_SIZE.slice(0, 1))

    mockRequest = makeLandGrantsRequest({ payload: { landAction: 'CMOR1' } })
    mockContext = { state: {}, referenceNumber: 'REF123' }
    mockH = makeViewToolkit()

    mockFormatParcelImplementations()
    fetchActionsForParcel.mockResolvedValue({
      actions: mockActions,
      parcel: { parcelId: 'parcel1', sheetId: 'sheet1', size: 10 }
    })
    validateApplication.mockResolvedValue({ valid: true, errorMessages: [] })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  /** land-grants-api rejecting one action. `passed: false` is what marks the
   *  message as a failure - the controller filters on it. */
  const mockValidationFailure = (code, description) =>
    validateApplication.mockResolvedValue({
      valid: false,
      errorMessages: [{ code, description, passed: false }]
    })

  test('has the select-actions view name', () => {
    expect(controller.viewName).toBe('select-actions')
  })

  describe('GET route handler', () => {
    beforeEach(() => {
      mockRequest.query = { parcelId: 'sheet1-parcel1' }
    })

    test('shows WBD1 with HEFER consent and no SSSI warning', async () => {
      config.get.mockImplementation((key) =>
        ['landGrants.enableHeferFeature', 'landGrants.enableSSSIFeature'].includes(key)
      )
      fetchActionsForParcel.mockResolvedValue({
        actions: [wbd1],
        parcel: { parcelId: 'parcel1', sheetId: 'sheet1', size: { unit: 'ha', value: 0.5 } }
      })

      await get()

      const [, model] = mockH.view.mock.calls[0]
      expect(model.pageConsents).toEqual(['hefer'])
      expect(model.actionItems[0].value).toBe('WBD1')
    })

    test('should redirect to /select-land-parcel if no selected land parcel is set', async () => {
      mockRequest.query = {}

      const result = await get()

      expect(controller.proceed).toHaveBeenCalledWith(mockRequest, mockH, '/select-land-parcel')
      expect(result).toBe('redirected')
    })

    test('should fetch actions for the parcel', async () => {
      mockRequest.query.parcelId = 'sheet2-parcel2'
      mockFormatParcelImplementations({ sheetId: 'sheet2', parcelId: 'parcel2' })

      await get()

      expect(fetchActionsForParcel).toHaveBeenCalledWith(
        {
          parcelId: 'parcel2',
          sheetId: 'sheet2',
          enabledLandActions,
          plannedActions: []
        },
        USER_CONTEXT
      )
    })

    test('should render the view with a flat actionItems list rather than grouped actions', async () => {
      await get()

      expect(mockH.view).toHaveBeenCalledWith(
        'select-actions',
        expect.objectContaining({
          parcelName: 'sheet1 parcel1',
          actionItems: expect.arrayContaining([
            expect.objectContaining({ value: 'CMOR1' }),
            expect.objectContaining({ value: 'UPL1' }),
            expect.objectContaining({ value: 'UPL2' })
          ])
        })
      )
      const { actionItems } = mockH.view.mock.calls[0][1]
      expect(actionItems).toHaveLength(3)
    })

    test('should surface a quantity input for explicitly quantity-required actions, and a read-only display for the rest', async () => {
      await get()

      const { actionItems } = mockH.view.mock.calls[0][1]
      const upl2 = actionItems.find((item) => item.value === 'UPL2')
      const cmor1 = actionItems.find((item) => item.value === 'CMOR1')

      expect(upl2.conditional.html).toContain('landActionQuantity_UPL2')
      expect(cmor1.conditional.html).toContain('id="landActionChosenArea_CMOR1"')
      expect(cmor1.conditional.html).not.toContain('<input')
    })

    test('should render the parcel summary list with reference and area', async () => {
      fetchActionsForParcel.mockResolvedValue({
        actions: mockActions,
        parcel: { parcelId: 'parcel1', sheetId: 'sheet1', size: { value: 45.22, unit: 'ha' } }
      })

      await get()

      const [, viewModel] = mockH.view.mock.calls[0]
      expect(viewModel.parcelSummaryList.rows).toEqual([
        { key: { text: 'Parcel reference' }, value: { text: 'sheet1 parcel1' } },
        { key: { text: 'Total area' }, value: { text: '45.22 hectares' } }
      ])
    })

    test('should show Cancel but keep the parcel Change link after coming through the parcel picker', async () => {
      mockRequest.query = {
        parcelId: 'sheet1-parcel1',
        origin: 'confirm-land-and-actions'
      }

      await get()

      const [, viewModel] = mockH.view.mock.calls[0]
      expect(viewModel.cancelHref).toBe('/confirm-land-and-actions')
      expect(viewModel.hideParcelChange).toBe(false)
      expect(viewModel.selectLandParcelPath).toBe(
        '/select-land-parcel?parcelId=sheet1-parcel1&origin=confirm-land-and-actions'
      )
    })

    test('should hide the parcel Change link when opened by Change or Add more actions on confirmation', async () => {
      mockRequest.query = {
        parcelId: 'sheet1-parcel1',
        origin: 'confirm-land-and-actions',
        changeActions: 'true'
      }

      await get()

      const [, viewModel] = mockH.view.mock.calls[0]
      expect(viewModel.cancelHref).toBe('/confirm-land-and-actions')
      expect(viewModel.hideParcelChange).toBe(true)
    })

    test('should not show Cancel or hide the parcel Change link in the normal journey', async () => {
      await get()

      const [, viewModel] = mockH.view.mock.calls[0]
      expect(viewModel.cancelHref).toBeUndefined()
      expect(viewModel.hideParcelChange).toBe(false)
      expect(viewModel.selectLandParcelPath).toBe('/select-land-parcel?parcelId=sheet1-parcel1')
    })

    test.each([
      [{}, '/select-land-parcel', '/select-land-parcel?parcelId=sheet1-parcel1'],
      [
        { origin: 'confirm-land-and-actions' },
        '/select-land-parcel',
        '/select-land-parcel?parcelId=sheet1-parcel1&origin=confirm-land-and-actions'
      ],
      [{ returnUrl: '/summary' }, '/summary', '/summary']
    ])('keeps the parcel selected only when Back returns to the picker (%j)', async (query, href, expectedHref) => {
      const baseViewModel = QuestionPageController.prototype.getViewModel()
      QuestionPageController.prototype.getViewModel.mockReturnValue({
        ...baseViewModel,
        backLink: { text: 'Back', href }
      })
      mockRequest.query = { parcelId: 'sheet1-parcel1', ...query }

      await get()

      expect(mockH.view.mock.lastCall[1].backLink).toEqual({ text: 'Back', href: expectedHref })
    })

    test('should return an empty pageConsents array when no action requires SSSI consent or HEFER', async () => {
      await get()

      const [, viewModel] = mockH.view.mock.calls[0]
      expect(viewModel.pageConsents).toEqual([])
    })

    test('should include hefer in pageConsents when an action requires a HEFER and the feature flag is on', async () => {
      config.get.mockImplementation((key) => key === 'landGrants.enableHeferFeature')
      fetchActionsForParcel.mockResolvedValue({
        actions: [{ ...mockActions[0], heferRequired: true }, mockActions[1], mockActions[2]],
        parcel: { parcelId: 'parcel1', sheetId: 'sheet1', size: 10 }
      })

      await get()

      const [, viewModel] = mockH.view.mock.calls[0]
      expect(viewModel.pageConsents).toEqual(['hefer'])
    })

    test('should include sssi in pageConsents when an action requires SSSI consent and the feature flag is on', async () => {
      config.get.mockImplementation((key) => key === 'landGrants.enableSSSIFeature')
      fetchActionsForParcel.mockResolvedValue({
        actions: [{ ...mockActions[0], sssiConsentRequired: true }, mockActions[1], mockActions[2]],
        parcel: { parcelId: 'parcel1', sheetId: 'sheet1', size: 10 }
      })

      await get()

      const [, viewModel] = mockH.view.mock.calls[0]
      expect(viewModel.pageConsents).toEqual(['sssi'])
    })

    test('should not include hefer in pageConsents when an action requires a HEFER but the feature flag is off', async () => {
      fetchActionsForParcel.mockResolvedValue({
        actions: [{ ...mockActions[0], heferRequired: true }, mockActions[1], mockActions[2]],
        parcel: { parcelId: 'parcel1', sheetId: 'sheet1', size: 10 }
      })

      await get()

      const [, viewModel] = mockH.view.mock.calls[0]
      expect(viewModel.pageConsents).toEqual([])
    })

    test('should pre-populate the quantity input with the value previously saved to state, on refresh', async () => {
      mockContext.state.landParcels = {
        'sheet1-parcel1': {
          actionsObj: {
            UPL2: { description: 'Heavy livestock grazing on moorland: UPL2', value: '1.5' }
          }
        }
      }

      await get()

      const { actionItems } = mockH.view.mock.calls[0][1]
      const upl2 = actionItems.find((item) => item.value === 'UPL2')

      expect(upl2.checked).toBe(true)
      expect(upl2.conditional.html).toContain('value="1.5"')
    })

    test('should handle fetch errors gracefully', async () => {
      fetchActionsForParcel.mockRejectedValue(new Error('API Error'))

      await get()

      expect(mockH.view).toHaveBeenCalledWith(
        'select-actions',
        expect.objectContaining({
          errors: expect.arrayContaining([
            expect.objectContaining({
              text: expect.stringContaining('Unable to find actions information')
            })
          ])
        })
      )

      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'error', messageFunc: expect.any(Function) }),
        expect.objectContaining({ sbi: '800000602', sheetId: 'sheet1', parcelId: 'parcel1' }),
        mockRequest
      )
    })

    test('should log when no actions found', async () => {
      fetchActionsForParcel.mockResolvedValue({
        actions: [],
        parcel: { parcelId: 'parcel1', sheetId: 'sheet1', size: 10 }
      })

      await get()

      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'error', messageFunc: expect.any(Function) }),
        expect.objectContaining({ sheetId: 'sheet1', parcelId: 'parcel1' }),
        mockRequest
      )
    })

    test('should return the unauthorized response when the user does not own the selected land parcel', async () => {
      controller.performAuthCheck.mockResolvedValue('failed auth check')

      const result = await get()

      expect(controller.performAuthCheck).toHaveBeenCalledWith(mockRequest, mockH, ['sheet1-parcel1'])
      expect(result).toEqual('failed auth check')
    })
  })

  describe('POST route handler', () => {
    beforeEach(() => {
      mockContext.state.selectedLandParcel = 'sheet1-parcel1'
      mockRequest.query = { parcelId: 'sheet1-parcel1' }
    })

    test('should show errors when no actions selected', async () => {
      mockRequest.payload = {}

      await post()

      expect(mockH.view).toHaveBeenCalledWith(
        'select-actions',
        expect.objectContaining({
          errors: [{ text: 'Select at least one action', href: '#landAction' }],
          selectedActionsErrorText: 'Select at least one action'
        })
      )
    })

    test('should not show an inline selection error when only a quantity is wrong', async () => {
      mockRequest.payload = { landAction: 'UPL2', landActionQuantity_UPL2: 'as' }

      await post()

      const [, model] = mockH.view.mock.calls[0]
      expect(model.selectedActionsErrorText).toBeUndefined()
    })

    test('should update state and proceed on valid submission', async () => {
      mockRequest.payload = { landAction: 'CMOR1' }

      const result = await post()

      expect(controller.setState).toHaveBeenCalledWith(
        mockRequest,
        expect.objectContaining({
          landParcels: {
            'sheet1-parcel1': {
              size: 10,
              updatedAt: expect.any(Number),
              actionsObj: {
                CMOR1: expect.objectContaining({
                  description: 'Assess moorland and produce a written record: CMOR1'
                })
              }
            }
          }
        })
      )
      expect(controller.proceed).toHaveBeenCalledWith(mockRequest, mockH, '/next-path')
      expect(result).toBe('redirected')
    })

    test('should add multiple independently-selected actions correctly (flat checkbox model)', async () => {
      mockRequest.payload = {
        landAction: ['CMOR1', 'UPL1']
      }

      await post()

      expect(controller.setState).toHaveBeenCalledWith(
        mockRequest,
        expect.objectContaining({
          landParcels: {
            'sheet1-parcel1': {
              size: 10,
              updatedAt: expect.any(Number),
              actionsObj: expect.objectContaining({
                CMOR1: expect.any(Object),
                UPL1: expect.any(Object)
              })
            }
          }
        })
      )
    })

    test('should save the sent claim, not the self-competing response, for a non-quantity action', async () => {
      mockRequest.payload = {
        landAction: ['UPL1', 'UPL2'],
        landActionQuantity_UPL2: '1',
        landActionQuantity_UPL1: '5'
      }
      fetchActionsWithPlannedActions.mockResolvedValue({
        actions: [
          { code: 'UPL1', availability: { unit: 'ha', value: 0 } },
          { code: 'UPL2', availability: { unit: 'ha', value: 2 } }
        ]
      })

      await post()

      expect(fetchActionsForParcel).toHaveBeenCalledTimes(1)
      expect(fetchActionsWithPlannedActions).toHaveBeenCalledWith(
        expect.objectContaining({
          plannedActions: [
            { actionCode: 'UPL1', quantity: 5, unit: 'ha' },
            { actionCode: 'UPL2', quantity: 1, unit: 'ha' }
          ]
        }),
        expect.anything()
      )
      const stateArg = controller.setState.mock.calls[0][1]
      expect(stateArg.landParcels['sheet1-parcel1'].actionsObj.UPL1.value).toBe(5)
    })

    test('should still send the unit for a quantity-required action with no availability restriction', async () => {
      fetchActionsForParcel.mockResolvedValue({
        actions: [{ ...UPL2, quantityRequired: true, availability: { unit: 'ha', value: null } }],
        parcel: { sheetId: 'sheet1', parcelId: 'parcel1', size: { unit: 'ha', value: 20 } }
      })
      mockRequest.payload = { landAction: ['UPL2'], landActionQuantity_UPL2: '7' }
      fetchActionsWithPlannedActions.mockResolvedValue({ actions: [] })

      await post()

      expect(fetchActionsWithPlannedActions).toHaveBeenCalledWith(
        expect.objectContaining({
          plannedActions: [{ actionCode: 'UPL2', quantity: 7, unit: 'ha' }]
        }),
        expect.anything()
      )
      const stateArg = controller.setState.mock.calls[0][1]
      expect(stateArg.landParcels['sheet1-parcel1'].actionsObj.UPL2).toEqual(
        expect.objectContaining({ value: 7, unit: 'ha' })
      )
    })

    test('should use quantityRequired for an unrestricted square-metre action', async () => {
      const hef1 = {
        code: 'HEF1',
        description: 'Maintain weatherproof traditional farm or forestry buildings: HEF1',
        version: '1.1.0',
        ratePerUnitGbp: 5,
        quantityRequired: true,
        availability: { unit: 'sqm', value: null }
      }
      fetchActionsForParcel.mockResolvedValue({
        actions: [hef1],
        parcel: { sheetId: 'sheet1', parcelId: 'parcel1', size: { unit: 'ha', value: 20 } }
      })
      mockRequest.payload = { landAction: 'HEF1', landActionQuantity_HEF1: '4' }
      fetchActionsWithPlannedActions.mockResolvedValue({
        actions: [{ code: 'HEF1', availability: { unit: 'sqm', value: null } }]
      })

      await post()

      expect(fetchActionsWithPlannedActions).toHaveBeenCalledWith(
        expect.objectContaining({
          plannedActions: [{ actionCode: 'HEF1', quantity: 4, unit: 'sqm' }]
        }),
        expect.anything()
      )
      const stateArg = controller.setState.mock.calls[0][1]
      expect(stateArg.landParcels['sheet1-parcel1'].actionsObj.HEF1).toEqual(
        expect.objectContaining({ value: 4, unit: 'sqm' })
      )
    })

    test('should use the source action quantity-required override when recomputed metadata omits it', async () => {
      const hef1 = {
        code: 'HEF1',
        description: 'Maintain weatherproof traditional farm or forestry buildings: HEF1',
        version: '1.1.0',
        quantityRequired: false,
        availability: { unit: 'sqm', value: null }
      }
      fetchActionsForParcel.mockResolvedValue({
        actions: [hef1],
        parcel: { sheetId: 'sheet1', parcelId: 'parcel1', size: { unit: 'ha', value: 20 } }
      })
      mockRequest.payload = { landAction: 'HEF1', landActionQuantity_HEF1: '4' }
      fetchActionsWithPlannedActions.mockResolvedValue({
        actions: [{ code: 'HEF1', availability: { unit: 'sqm', value: 0 } }]
      })

      await post()

      const stateArg = controller.setState.mock.calls[0][1]
      expect(stateArg.landParcels['sheet1-parcel1'].actionsObj.HEF1).toEqual(
        expect.objectContaining({ value: 4, unit: 'sqm' })
      )
    })

    test.each([true, undefined])(
      'saves WBD1 pond quantity and consent with quantityRequired=%j',
      async (quantityRequired) => {
        config.get.mockImplementation((key) => key === 'landGrants.enableHeferFeature')
        fetchActionsForParcel.mockResolvedValue({
          actions: [{ ...wbd1, quantityRequired }],
          parcel: { sheetId: 'sheet1', parcelId: 'parcel1', size: { unit: 'ha', value: 0.5 } }
        })
        mockRequest.payload = { landAction: 'WBD1', landActionQuantity_WBD1: '4' }
        fetchActionsWithPlannedActions.mockResolvedValue({
          actions: [{ code: 'WBD1', availability: { unit: 'count', value: null } }]
        })

        await post()

        expect(fetchActionsWithPlannedActions).toHaveBeenCalledWith(
          expect.objectContaining({ plannedActions: [{ actionCode: 'WBD1', quantity: 4, unit: 'count' }] }),
          expect.anything()
        )
        const state = controller.setState.mock.calls[0][1]
        expect(state.landParcels['sheet1-parcel1'].actionsObj.WBD1).toMatchObject({
          value: 4,
          unit: 'count',
          consents: ['hefer']
        })
      }
    )

    test.each(['0', '-11', '1.2', '11.22001', 'as', ''])(
      'rejects WBD1 quantity %j on submission and retains the input',
      async (quantity) => {
        fetchActionsForParcel.mockResolvedValue({
          actions: [wbd1],
          parcel: { sheetId: 'sheet1', parcelId: 'parcel1', size: { unit: 'ha', value: 0.5 } }
        })
        mockRequest.payload = { landAction: 'WBD1', landActionQuantity_WBD1: quantity }

        await post()

        const [, model] = mockH.view.mock.calls[0]
        expect(model.errors).toEqual([{ text: PONDS_INVALID, href: '#landActionQuantity_WBD1', code: 'WBD1' }])
        expect(model.actionItems[0].conditional.html).toContain(`value="${quantity}"`)
        expect(controller.setState).not.toHaveBeenCalled()
        expect(controller.proceed).not.toHaveBeenCalled()
        expect(validateApplication).not.toHaveBeenCalled()
      }
    )

    test('should keep the original uncompeted actions when the recompute fetch fails', async () => {
      mockRequest.payload = {
        landAction: ['UPL1', 'UPL2'],
        landActionQuantity_UPL2: '1'
      }
      fetchActionsWithPlannedActions.mockRejectedValue(Object.assign(new Error('boom'), { status: 503 }))

      await post()

      const stateArg = controller.setState.mock.calls[0][1]
      expect(stateArg.landParcels['sheet1-parcel1'].actionsObj.UPL1.value).toBe(5)
    })

    test.each([
      ['has no submitted quantity', { landAction: 'UPL2' }],
      ['has a submitted quantity of 0', { landAction: 'UPL2', landActionQuantity_UPL2: '0' }],
      ['has a non-numeric submitted quantity', { landAction: 'UPL2', landActionQuantity_UPL2: 'as' }],
      [
        'has a submitted quantity with more than 4 decimal places',
        { landAction: 'UPL2', landActionQuantity_UPL2: '11.22001' }
      ]
    ])('should show an error and not save state when a quantity-required action %s', async (_case, payload) => {
      mockRequest.payload = payload

      await post()

      expect(mockH.view).toHaveBeenCalledWith(
        'select-actions',
        expect.objectContaining({
          errors: [{ text: HECTARES_INVALID, href: '#landActionQuantity_UPL2', code: 'UPL2' }]
        })
      )
      expect(controller.setState).not.toHaveBeenCalled()
      expect(controller.proceed).not.toHaveBeenCalled()
    })

    test('should use the on-blur maximum quantity message on submission', async () => {
      fetchActionsForParcel.mockResolvedValue({
        actions: [
          {
            ...UPL2,
            quantityRequired: true,
            availability: { ...UPL2.availability, type: 'total', value: 0.276 }
          }
        ],
        parcel: { parcelId: 'parcel1', sheetId: 'sheet1', size: 10 }
      })
      mockRequest.payload = { landAction: 'UPL2', landActionQuantity_UPL2: '0.277', action: 'validate' }

      await post()

      expect(mockH.view).toHaveBeenCalledWith(
        'select-actions',
        expect.objectContaining({
          errors: [
            {
              text: HECTARES_MORE_THAN_AVAILABLE,
              href: '#landActionQuantity_UPL2',
              code: 'UPL2'
            }
          ]
        })
      )
      expect(controller.setState).not.toHaveBeenCalled()
      expect(controller.proceed).not.toHaveBeenCalled()
      expect(validateApplication).not.toHaveBeenCalled()
    })

    test('should preserve a submitted total action quantity in the error response hidden field and display', async () => {
      const partialAction = {
        ...UPL2,
        quantityRequired: true,
        availability: { ...UPL2.availability, type: 'partial' }
      }
      const totalAction = {
        code: 'CLIG3',
        isAvailable: true,
        description: 'Manage grassland',
        quantityRequired: false,
        availability: { value: 3.189, unit: 'ha', type: 'total' }
      }
      fetchActionsForParcel.mockResolvedValue({
        actions: [partialAction, totalAction],
        parcel: { parcelId: 'parcel1', sheetId: 'sheet1', size: { value: 3.189, unit: 'ha' } }
      })
      mockRequest.payload = {
        landAction: ['UPL2', 'CLIG3'],
        landActionQuantity_UPL2: '4.00001',
        landActionQuantity_CLIG3: '2.189'
      }

      await post()

      expect(mockH.view).toHaveBeenCalledWith(
        'select-actions',
        expect.objectContaining({
          errors: [
            {
              text: HECTARES_INVALID,
              href: '#landActionQuantity_UPL2',
              code: 'UPL2'
            }
          ]
        })
      )

      const { actionItems, chosenAreaFieldsHtml } = mockH.view.mock.calls[0][1]
      const clig3 = actionItems.find((item) => item.value === 'CLIG3')

      expect(clig3.checked).toBe(true)
      expect(clig3.conditional.html).toContain('2.1890 hectares')
      expect(chosenAreaFieldsHtml).toContain('name="landActionQuantity_CLIG3" value="2.189"')
    })

    test('should normalise a bare decimal quantity to a leading-zero value before saving state', async () => {
      mockRequest.payload = { landAction: 'UPL2', landActionQuantity_UPL2: '.5' }

      await post()

      expect(controller.setState).toHaveBeenCalled()
      const stateArg = controller.setState.mock.calls[0][1]
      expect(stateArg.landParcels['sheet1-parcel1'].actionsObj.UPL2.value).toBe(0.5)
    })

    test('should store the submitted quantity override for an action that requires one', async () => {
      mockRequest.payload = {
        landAction: 'UPL2',
        landActionQuantity_UPL2: '1.5'
      }

      await post()

      const stateArg = controller.setState.mock.calls[0][1]
      expect(stateArg.landParcels['sheet1-parcel1'].actionsObj.UPL2.value).toBe(1.5)
    })

    test('should not persist a quantity for an action that does not require one, even if submitted', async () => {
      mockRequest.payload = {
        landAction: 'CMOR1',
        landActionQuantity_CMOR1: '2'
      }

      await post()

      const stateArg = controller.setState.mock.calls[0][1]
      expect(stateArg.landParcels['sheet1-parcel1'].actionsObj.CMOR1.value).toBe(10)
    })

    test('should not save anything to state when no action is selected', async () => {
      mockRequest.payload = { landActionQuantity_UPL2: '1.5' }

      await post()

      expect(mockH.view).toHaveBeenCalledWith(
        'select-actions',
        expect.objectContaining({
          errors: [{ text: 'Select at least one action', href: '#landAction' }]
        })
      )
      expect(controller.setState).not.toHaveBeenCalled()
    })

    test('should show validation errors from API', async () => {
      mockRequest.payload = { landAction: 'CMOR1', action: 'validate' }
      mockValidationFailure('CMOR1', 'Invalid area')

      await post()

      expect(mockH.view).toHaveBeenCalledWith(
        'select-actions',
        expect.objectContaining({
          errors: [{ text: 'Invalid area', href: '#landActionQuantity_CMOR1', code: 'CMOR1' }]
        })
      )
      expect(controller.proceed).not.toHaveBeenCalled()
    })

    test('should show the recomputed available area in the checkbox hint when application validation fails', async () => {
      mockRequest.payload = {
        landAction: ['UPL1', 'UPL2'],
        landActionQuantity_UPL2: '1',
        landActionQuantity_UPL1: '4',
        action: 'validate'
      }
      fetchActionsWithPlannedActions.mockResolvedValue({
        actions: [
          { code: 'UPL1', availability: { unit: 'ha', value: 4 } },
          { code: 'UPL2', availability: { unit: 'ha', value: 2 } }
        ]
      })
      mockValidationFailure('UPL2', 'Not enough available area')

      await post()

      const { actionItems } = mockH.view.mock.calls[0][1]
      const upl2 = actionItems.find((item) => item.value === 'UPL2')

      expect(upl2.html).toContain('2.0000 hectares available')
      expect(upl2.html).not.toContain('3.0000 hectares available')
    })

    test('should report an API validation error with the same wording in the summary and on the field', async () => {
      mockRequest.payload = { landAction: 'UPL2', landActionQuantity_UPL2: '1', action: 'validate' }
      mockValidationFailure('UPL2', 'The amount of land must be the same as or less than the available area')

      await post()

      const { errors, actionItems } = mockH.view.mock.calls[0][1]
      const upl2 = actionItems.find((item) => item.value === 'UPL2')

      expect(errors[0].text).toBe('The amount of land must be the same as or less than the available area')
      expect(upl2.conditional.html).toContain(errors[0].text)
    })

    test('should link a validation error to the specific action quantity input by code, not position', async () => {
      mockRequest.payload = { landAction: ['CMOR1', 'UPL1'], action: 'validate' }
      mockValidationFailure('UPL1', 'Invalid quantity')

      await post()

      expect(mockH.view).toHaveBeenCalledWith(
        'select-actions',
        expect.objectContaining({
          errors: [{ text: 'Invalid quantity', href: '#landActionQuantity_UPL1', code: 'UPL1' }]
        })
      )
    })

    test('should keep the just-submitted selections checked when the API validation fails', async () => {
      mockRequest.payload = {
        landAction: ['CMOR1', 'UPL2'],
        landActionQuantity_UPL2: '1.5',
        landActionQuantity_CMOR1: '10',
        action: 'validate'
      }
      validateApplication.mockResolvedValue({
        valid: false,
        errorMessages: [{ code: 'UPL2', description: 'Invalid quantity', passed: false }]
      })

      await post()

      const { actionItems } = mockH.view.mock.calls[0][1]
      const cmor1 = actionItems.find((item) => item.value === 'CMOR1')
      const upl2 = actionItems.find((item) => item.value === 'UPL2')

      expect(cmor1.checked).toBe(true)
      expect(upl2.checked).toBe(true)
      expect(upl2.conditional.html).toContain('value="1.5"')
    })

    test('should render data-total-available-area from the static, uncompeted total even after a competing recompute', async () => {
      mockRequest.payload = {
        landAction: ['UPL1', 'UPL2'],
        landActionQuantity_UPL2: '1.5',
        action: 'validate'
      }
      fetchActionsWithPlannedActions.mockResolvedValue({
        actions: [
          { code: 'UPL1', availability: { unit: 'ha', value: 0 } },
          { code: 'UPL2', availability: { unit: 'ha', value: 0 } }
        ]
      })
      validateApplication.mockResolvedValue({
        valid: false,
        errorMessages: [{ code: 'UPL2', description: 'Invalid quantity', passed: false }]
      })

      await post()

      const { actionItems } = mockH.view.mock.calls[0][1]
      const upl2 = actionItems.find((item) => item.value === 'UPL2')

      expect(upl2.attributes['data-total-available-area']).toBe(3)
    })

    test('should keep a non-quantity action visible after a failed validation even when unchecked and fully competed away', async () => {
      mockRequest.payload = {
        landAction: 'UPL2',
        landActionQuantity_UPL2: '3',
        action: 'validate'
      }
      fetchActionsWithPlannedActions.mockResolvedValue({
        actions: [
          { code: 'UPL1', availability: { unit: 'ha', value: 0 } },
          { code: 'UPL2', availability: { unit: 'ha', value: 0 } }
        ]
      })
      validateApplication.mockRejectedValue(new Error('API issue'))

      await post()

      const { actionItems } = mockH.view.mock.calls[0][1]
      const upl1 = actionItems.find((item) => item.value === 'UPL1')

      expect(upl1).toBeDefined()
      expect(upl1.checked).toBe(false)
    })

    test('should highlight the govukInput for the action whose quantity failed validation', async () => {
      mockRequest.payload = {
        landAction: 'UPL2',
        landActionQuantity_UPL2: '1',
        action: 'validate'
      }
      validateApplication.mockResolvedValue({
        valid: false,
        errorMessages: [
          {
            code: 'UPL2',
            description: 'The amount of land must be the same as or less than the available area',
            passed: false
          }
        ]
      })

      await post()

      const { actionItems } = mockH.view.mock.calls[0][1]
      const upl2 = actionItems.find((item) => item.value === 'UPL2')

      expect(upl2.conditional.html).toContain('govuk-input--error')
      expect(upl2.conditional.html).toContain('The amount of land must be the same as or less than the available area')
    })

    test('should not highlight quantity inputs for actions unaffected by the validation error', async () => {
      mockRequest.payload = {
        landAction: ['UPL2'],
        landActionQuantity_UPL2: '1',
        action: 'validate'
      }
      validateApplication.mockResolvedValue({
        valid: false,
        errorMessages: [{ code: 'CMOR1', description: 'Some other error', passed: false }]
      })

      await post()

      const { actionItems } = mockH.view.mock.calls[0][1]
      const upl2 = actionItems.find((item) => item.value === 'UPL2')

      expect(upl2.conditional.html).not.toContain('govuk-input--error')
    })

    test('should keep the just-submitted selections checked when validateApplication throws', async () => {
      mockRequest.payload = {
        landAction: 'CMOR1',
        landActionQuantity_CMOR1: '10',
        action: 'validate'
      }
      validateApplication.mockRejectedValue(new Error('Validation API failed'))

      await post()

      const { actionItems } = mockH.view.mock.calls[0][1]
      expect(actionItems.find((item) => item.value === 'CMOR1').checked).toBe(true)
    })

    test('should return the unauthorized response when the user does not own the selected land parcel', async () => {
      controller.performAuthCheck.mockResolvedValue('failed auth check')

      const result = await post()

      expect(controller.performAuthCheck).toHaveBeenCalledWith(mockRequest, mockH, ['sheet1-parcel1'])
      expect(result).toEqual('failed auth check')
    })
  })
})
