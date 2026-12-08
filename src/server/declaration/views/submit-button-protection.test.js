// @vitest-environment jsdom
import { Button, createAll } from 'govuk-frontend'
import { createPageRenderer } from '~/src/server/common/test-helpers/component-helpers.js'

const cases = [
  { template: 'check-responses-page.html', views: 'src/server/check-responses/views', key: 'Enter' },
  { template: 'declaration-page.html', views: 'src/server/declaration/views', key: ' ' },
  { template: 'woodland-declaration-page.html', views: 'src/server/woodland/views', key: 'Enter' },
  { template: 'submit-your-application.html', views: 'src/server/land-grants/views', key: ' ', action: 'send' },
  {
    template: 'submission.html',
    views: 'src/server/non-land-grants/pigs-might-fly/views',
    key: 'Enter',
    action: 'send'
  }
]

describe('Custom submission buttons', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    document.body.classList.add('govuk-frontend-supported')
  })

  afterEach(() => {
    document.body.replaceChildren()
    document.body.classList.remove('govuk-frontend-supported')
    vi.useRealTimers()
  })

  it.each(cases)('lets a user submit $template once per activation window', ({ template, views, key, action }) => {
    const render = createPageRenderer(import.meta.url, template, {}, [views])
    const $ = render({
      pageTitle: 'Submit application',
      declarationContent: { submitButtonText: 'Confirm and send', hiddenFields: { guidanceRead: 'true' } },
      page: { model: { sections: [] }, def: { metadata: {} } }
    })
    document.body.innerHTML = $('main form[method="post"]').toString()
    createAll(Button)

    const form = document.querySelector('form')
    const button = form.querySelector('button[type="submit"]')
    const submissions = []
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      submissions.push({ submitter: event.submitter, data: new FormData(form, event.submitter) })
    })

    button.focus()
    const keydown = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    expect(button.dispatchEvent(keydown)).toBe(true)
    // JSDOM does not synthesize the click from native keyboard activation.
    button.click()
    button.click()

    expect(submissions).toHaveLength(1)
    expect(submissions[0].submitter).toBe(button)
    expect(submissions[0].data.get('crumb')).toBe('test-crumb')
    expect(submissions[0].data.get('action')).toBe(action ?? null)
    if (template.endsWith('declaration-page.html')) {
      expect(submissions[0].data.get('guidanceRead')).toBe('true')
    }

    vi.advanceTimersByTime(1000)
    button.click()
    expect(submissions).toHaveLength(2)
  })
})
