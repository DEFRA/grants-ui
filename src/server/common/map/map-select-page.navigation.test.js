import { FormModel } from '@defra/forms-engine-plugin/engine/models/FormModel.js'
import MapSelectPageController from './map-select-page.controller.js'

vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/QuestionPageController.js')
)

it('keeps multi-select POST reachable when an earlier parcel page contributes landParcels to state', () => {
  const multiPath = '/select-multiple-land-parcels'
  const model = new FormModel(
    {
      name: 'Example grant with map',
      engine: 'V2',
      sections: [],
      lists: [],
      conditions: [],
      startPage: '/select-land-parcel',
      metadata: { pageConfig: { [multiPath]: { multiSelect: true } } },
      pages: [
        {
          path: '/select-land-parcel',
          title: 'Select a land parcel',
          controller: 'MapSelectPageController',
          components: []
        },
        {
          path: multiPath,
          title: 'Select land parcels',
          controller: 'MapSelectPageController',
          components: [{ type: 'HiddenField', name: 'selectedParcelsDisplay', title: 'Land parcels', options: {} }]
        }
      ]
    },
    { basePath: 'example-grant-with-map' },
    {},
    { MapSelectPageController }
  )
  const path = `/example-grant-with-map${multiPath}`
  const context = model.getFormContext(
    {
      method: 'post',
      path,
      url: new URL(path, 'http://localhost'),
      params: { slug: 'example-grant-with-map', path: multiPath.slice(1) },
      query: {},
      payload: { landParcels: ['NY1215-1016', 'SD6251-8952'] },
      app: { model }
    },
    { $$__referenceNumber: 'TEST-REF', landParcels: {} }
  )

  expect(context.paths.at(-1)).toBe(multiPath)
  expect(context.state.landParcels).toEqual({})
})
