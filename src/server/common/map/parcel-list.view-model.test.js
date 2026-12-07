import { buildParcelList, paginateParcelList } from './parcel-list.view-model.js'

describe('buildParcelList', () => {
  const parcel = (sheetId, parcelId, value = 1.5, actions = []) => ({ sheetId, parcelId, area: { value }, actions })

  it('sorts parcel references numerically, without changing the API array', () => {
    const parcels = [parcel('SO3757', '3187'), parcel('SO3757', '3184'), parcel('SO3758', '0001')]
    expect(buildParcelList(parcels, {}).parcels.map((p) => p.reference)).toEqual([
      'SO3757 3184',
      'SO3757 3187',
      'SO3758 0001'
    ])
    expect(parcels[0].parcelId).toBe('3187')
  })

  it('marks added parcels without calculating action counts or requirements', () => {
    const actions = [
      { code: 'A', availability: { value: 1 }, sssiConsentRequired: true },
      { code: 'B', availability: { value: 0 } },
      { code: 'OTHER', availability: { value: 1 }, heferRequired: true }
    ]
    const {
      parcels: [result]
    } = buildParcelList([parcel('SO3757', '3184', 38.7654, actions)], {
      landParcels: { 'SO3757-3184': { actionsObj: { A: { value: 1 } } } }
    })
    expect(result).toMatchObject({
      reference: 'SO3757 3184',
      area: '38.7654 ha',
      actionCount: undefined,
      added: true
    })
    expect(result).not.toHaveProperty('notice')
  })

  it('distinguishes missing area from zero and does not tag parcels without saved actions', () => {
    const { parcels: results } = buildParcelList([parcel('SO3757', '3184', null), parcel('SO3757', '3185', 0)], {
      selectedParcelId: 'SO3757-3184',
      landParcels: { 'SO3757-3184': { actionsObj: {} } }
    })
    expect(results.map((p) => [p.area, p.added])).toEqual([
      ['Not available', false],
      ['0.0000 ha', false]
    ])
  })

  it('totals the known areas to the same precision as each parcel', () => {
    expect(buildParcelList([parcel('SO3757', '3184', 1.25), parcel('SO3757', '3185', null)], {}).totalArea).toBe(
      '1.2500'
    )
    expect(buildParcelList([], {})).toEqual({ parcels: [], totalArea: '0.0000' })
  })
})

describe('paginateParcelList', () => {
  function parcels(count) {
    return buildParcelList(
      Array.from({ length: count }, (_, index) => ({
        sheetId: 'SD7148',
        parcelId: String(9000 + index),
        area: { value: 1.5 }
      })).reverse(),
      {}
    ).parcels
  }

  it.each([
    [0, 0, false],
    [8, 8, false],
    [20, 20, false],
    [21, 20, true],
    [45, 20, true]
  ])('returns the first range for %i parcels', (total, last, paginated) => {
    const view = paginateParcelList(parcels(total), 20, undefined)
    expect(view.parcels).toHaveLength(last)
    expect(view.parcelRange).toEqual({ first: total ? 1 : 0, last, total })
    expect(Boolean(view.parcelPagination)).toBe(paginated)
  })

  it.each([
    [3, { first: 41, last: 45, total: 45 }],
    [99, { first: 1, last: 20, total: 45 }]
  ])('returns the correct range when requesting page %i', (page, range) => {
    expect(paginateParcelList(parcels(45), 20, page).parcelRange).toEqual(range)
  })

  it('includes neighbouring pages and ellipses, and carries only available off-page parcels', () => {
    const view = paginateParcelList(parcels(42), 1, 7, ['SD7148-9000', 'SD7148-9006', 'SD7148-9999'])
    expect(view.parcelPagination.items).toEqual([1, null, 6, 7, 8, null, 42])
    expect(view.carriedParcelIds).toEqual(['SD7148-9000'])
  })
})
