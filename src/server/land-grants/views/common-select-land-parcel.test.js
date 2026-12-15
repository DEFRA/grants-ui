import { describe, expect, it } from 'vitest'
import { createPageRenderer } from '~/src/server/common/test-helpers/component-helpers.js'

const renderPage = createPageRenderer(import.meta.url, 'common-select-land-parcel.html', {
  pageTitle: 'Select land parcel for actions',
  selectionMode: 'single',
  parcels: [
    { value: 'SD6351-8781', text: 'SD6351 8781' },
    { value: 'SD6351-8782', text: 'SD6351 8782' }
  ]
})

describe('common-select-land-parcel.html', () => {
  it('preselects the saved land parcel in single selection mode', () => {
    const $ = renderPage({ selectedParcelIds: ['SD6351-8782'] })
    const checkedRadios = $('input[type="radio"][name="landParcels"]:checked')

    expect(checkedRadios).toHaveLength(1)
    expect(checkedRadios.val()).toBe('SD6351-8782')
  })
})
