import { createComponentRenderer } from '~/src/server/common/test-helpers/component-helpers.js'

const renderAccountBar = createComponentRenderer(import.meta.url, 'defraAccountBar')

describe('Account Bar Component', () => {
  test('renders the SBI from the precise sbi parameter without changing display text', () => {
    const $accountBar = renderAccountBar({
      organisationName: 'Test Farm',
      sbi: '800000602',
      name: 'John Doe'
    })

    expect($accountBar('.defra-account-bar').text()).toContain('Test Farm')
    expect($accountBar('.defra-account-bar').text()).toContain('Single business identifier (SBI): 800000602')
    expect($accountBar('.defra-account-bar').text()).toContain('John Doe')
  })

  test('keeps the SBI and sign-out link visible if DAL names are unavailable', () => {
    const $ = renderAccountBar({ sbi: '800000602' })

    expect($('.defra-account-bar').text()).toContain('Single business identifier (SBI): 800000602')
    expect($('a[href="/auth/sign-out"]').text()).toBe('Sign out')
    expect($('.defra-account-bar .govuk-visually-hidden')).toHaveLength(0)
  })
})
