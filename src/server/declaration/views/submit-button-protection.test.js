// @vitest-environment jsdom
import { Button, createAll } from 'govuk-frontend'
import { createPageRenderer } from '~/src/server/common/test-helpers/component-helpers.js'

afterEach(() => {
  document.body.replaceChildren()
  document.body.classList.remove('govuk-frontend-supported')
  vi.useRealTimers()
})

it.each([
  ['declaration-page.html', 'declaration/views'],
  ['woodland-declaration-page.html', 'woodland/views'],
  ['submit-your-application.html', 'land-grants/views'],
  ['submission.html', 'non-land-grants/pigs-might-fly/views']
])('prevents a double submission from %s', (template, views) => {
  const render = createPageRenderer(import.meta.url, template, {}, [`src/server/${views}`])
  const $ = render({
    declarationContent: { submitButtonText: 'Confirm and send' },
    page: { model: { sections: [] }, def: { metadata: {} } }
  })
  vi.useFakeTimers()
  document.body.classList.add('govuk-frontend-supported')
  document.body.innerHTML = $('main form[method="post"]').toString()
  createAll(Button)

  const form = document.querySelector('form')
  const submit = vi.fn((event) => event.preventDefault())
  form.addEventListener('submit', submit)
  const button = form.querySelector('button')
  button.click()
  button.click()

  expect(submit).toHaveBeenCalledTimes(1)
})
