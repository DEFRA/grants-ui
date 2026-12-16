import { Then } from '@cucumber/cucumber'
import expect from '../support/expect.js'
import { analyzeAccessibility } from '../utils/accessibility.js'
import referenceNumbers from '../utils/reference-number-store.js'
import { transformStepArgument } from '../utils/step-argument-transformation.js'
import AutocompleteField from '../page-objects/auto-complete.field.js'
import CheckDetailsPage from '../page-objects/check-details.page.js'
import DefraAccountBar from '../page-objects/defra-account-bar.js'
import SummaryPage from '../page-objects/summary.page.js'
import PrintSubmittedApplicationPage from '../page-objects/print-submitted-application.page.js'
import TaskListPage from '../page-objects/task-list.page.js'

Then('(the user )pauses', async function () {
  await this.page.pause()
})

Then('a new tab should be opened at URL {string} and closed by the user', async function (expectedPath) {
  const newPage = await this.context.waitForEvent('page')
  await newPage.waitForLoadState()
  await expect(newPage).toHaveURL(new RegExp(expectedPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  await newPage.close()
})

Then('no option should be selected', async function () {
  const inputs = this.page.locator('//input[@checked]')
  await expect(inputs).toHaveCount(0)
})

Then('(the user )should see value {string} for {string}', async function (value, label) {
  await expect(this.page.getByLabel(label, { exact: true })).toHaveValue(value)
})

Then('the footer should contain the following links', async function (dataTable) {
  for (const row of dataTable.hashes()) {
    const linkText = row.TEXT
    const url = row.URL
    const link = this.page.locator(`//footer//a[contains(text(),'${linkText}')]`)
    await expect(link).toBeVisible()
    if (url) {
      await expect(link).toHaveAttribute('href', url)
    }
  }
})

Then('(the user )should see {string} in their available grants', async function (grantName) {
  const link = this.page.locator(`//main//a[contains(text(),'${grantName}')]`)
  await expect(link).toBeVisible()
})

Then('(the user )should not see {string} in their available grants', async function (grantName) {
  const link = this.page.locator(`//main//a[contains(text(),'${grantName}')]`)
  await expect(link).not.toBeVisible()
})

Then('the page is analyzed for accessibility', async function () {
  await analyzeAccessibility(this.page)
})

Then('(the user )should see (configurable )heading {string}', async function (text) {
  const truncated = text.indexOf("'") > -1 ? text.substring(0, text.indexOf("'")) : text
  await expect(this.page.locator(`//h1[contains(normalize-space(.),'${truncated}')]`)).toBeVisible()
})

Then('(the user )should see label heading {string}', async function (text) {
  const truncated = text.indexOf("'") > -1 ? text.substring(0, text.indexOf("'")) : text
  await expect(this.page.locator(`//h1/label[contains(text(),'${truncated}')]`)).toBeVisible()
})

Then('(the user )should see task title {string}', async function (text) {
  const truncated = text.indexOf("'") > -1 ? text.substring(0, text.indexOf("'")) : text
  await expect(this.page.locator("//h2[@id='section-title']")).toHaveText(truncated)
})

Then('(the user )should (still )be (back )at URL {string}', async function (expectedPath) {
  const escapedPath = expectedPath.replace(/^\//, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pathPattern = new RegExp(`/${escapedPath}(?:/|$)`)
  await expect(this.page).toHaveURL((url) => pathPattern.test(url.pathname))
})

Then('(the user )should have an application reference in the URL', async function () {
  await expect(this.page).toHaveURL((url) => /^[A-Z0-9]+-[A-Z0-9]+-[A-Z0-9]+$/i.test(url.searchParams.get('ref') ?? ''))
  referenceNumbers.push(new URL(this.page.url()).searchParams.get('ref'))
})

Then('(the user )should have application reference {string} in the URL', async function (reference) {
  const expected = transformStepArgument(reference).trim()
  await expect(this.page).toHaveURL((url) => url.searchParams.get('ref')?.toUpperCase() === expected.toUpperCase())
})

Then('(the user )should not have application reference {string} in the URL', async function (reference) {
  const expected = transformStepArgument(reference).trim()
  await expect(this.page).toHaveURL((url) => {
    const ref = url.searchParams.get('ref')
    return Boolean(ref) && ref.toUpperCase() !== expected.toUpperCase()
  })
})

Then('(the user )should see the following applications', async function (dataTable) {
  const expected = dataTable.hashes().map((row) => ({
    reference: transformStepArgument(row.REFERENCE).trim().toUpperCase(),
    status: row.STATUS,
    action: row.ACTION
  }))
  // In the order listed: newest first.
  const rows = this.page.locator('table.govuk-table tbody tr')
  await expect(rows).toHaveCount(expected.length)
  const actual = await rows.evaluateAll((trs) =>
    trs.map((tr) => {
      const reference = tr.querySelector('th').textContent.trim()
      const status = tr.querySelector('.govuk-tag').textContent.trim()
      // Only a withdrawn application offers no action; every other row must link.
      const action = status === 'Withdrawn' ? '' : tr.querySelector('a').textContent.replace(reference, '').trim()
      return { reference: reference.toUpperCase(), status, action }
    })
  )
  expect(actual).toEqual(expected)
})

Then('(the user )should see answer {string} for question {string}', async function (answer, question) {
  const summaryPage = new SummaryPage(this.page)
  const actualAnswers = await summaryPage.answers()
  expect(actualAnswers).toContainEqual({ question, answers: [answer] })
})

Then('(the user )should see the following answers', async function (dataTable) {
  const expectedAnswers = []
  let summaryAnswer = {}

  for (const row of dataTable.hashes()) {
    const question = row.QUESTION
    const answer = transformStepArgument(row.ANSWER)

    if (question) {
      summaryAnswer = { question, answers: [] }
      expectedAnswers.push(summaryAnswer)
    }

    if (answer) {
      summaryAnswer.answers.push(answer)
    }
  }

  const summaryPage = new SummaryPage(this.page)
  const actualAnswers = await summaryPage.answers()
  expect(actualAnswers).toEqual(expectedAnswers)
})

Then('(the user )should not see an answer labelled {string}', async function (label) {
  const labels = await this.page.locator('main .govuk-summary-list__key').allTextContents()
  expect(labels.map((text) => text.trim())).not.toContain(label)
})

Then('(the user )should see the following summary cards', async function (dataTable) {
  const expectedCards = []
  for (const row of dataTable.hashes()) {
    if (row.CARD) {
      expectedCards.push({ title: row.CARD, rows: [] })
    }
    expectedCards.at(-1).rows.push({ question: row.QUESTION, answer: transformStepArgument(row.ANSWER) })
  }

  const cards = this.page.locator('main .govuk-summary-card')
  await expect(cards).toHaveCount(expectedCards.length)
  const actualCards = await cards.evaluateAll((elements) =>
    elements.map((card) => ({
      title: card.querySelector('.govuk-summary-card__title').textContent.trim(),
      rows: [...card.querySelectorAll('.govuk-summary-list__row')].map((row) => ({
        question: row.querySelector('.govuk-summary-list__key').textContent.trim(),
        answer: row.querySelector('.govuk-summary-list__value').textContent.trim()
      }))
    }))
  )
  expect(actualCards).toEqual(expectedCards)
})

Then('(the user )should be able to check the following details', async function (dataTable) {
  const expectedDetails = []
  let detail = {}

  for (const row of dataTable.hashes()) {
    if (row.QUESTION) {
      detail = { question: row.QUESTION, answers: [] }
      expectedDetails.push(detail)
    }

    if (row.ANSWER) {
      detail.answers.push(row.ANSWER)
    }
  }

  const checkDetailsPage = new CheckDetailsPage(this.page)
  const actualDetails = await checkDetailsPage.details()
  expect(actualDetails).toEqual(expectedDetails)
})

Then('(the user )should see the following submitted application details', async function (dataTable) {
  const printPage = new PrintSubmittedApplicationPage(this.page)
  const [referenceNumber, applicantDetails, submittedAnswers] = await Promise.all([
    printPage.referenceNumber(),
    printPage.applicantDetails(),
    printPage.submittedAnswers()
  ])

  let processingApplicantDetails = false
  let processingSubmittedAnswers = false

  for (const row of dataTable.raw()) {
    const [key, value] = row

    if (key === 'Application number') {
      expect(referenceNumber).toEqual(transformStepArgument(value))
      continue
    }

    if (key === 'Applicant details') {
      processingApplicantDetails = true
      processingSubmittedAnswers = false
      continue
    }

    if (key === 'Submitted answers') {
      processingApplicantDetails = false
      processingSubmittedAnswers = true
      continue
    }

    if (processingApplicantDetails) {
      const match = applicantDetails.find((a) => a.title === key)
      expect(match?.value).toBeTruthy()
      continue
    }

    if (processingSubmittedAnswers) {
      const match = submittedAnswers.find((a) => a.question === key)
      expect(match?.answer).toEqual(transformStepArgument(value))
    }
  }
})

Then('(the user )should see the following configurable content', async function (dataTable) {
  const printPage = new PrintSubmittedApplicationPage(this.page)
  for (const [text] of dataTable.rows()) {
    const hasContent = await printPage.hasConfigurableContent(text)
    expect(hasContent).toBe(true)
  }
})

Then('(the user )should see the following configurable copy', async function (dataTable) {
  for (const [text] of dataTable.raw()) {
    await expect(this.page.getByText(text, { exact: false }).first()).toBeVisible()
  }
})

Then('(the user )should see a/an {string} reference number for their application', async function (prefix) {
  const selector = this.page.locator('//h1/following-sibling::div[1]/strong')
  await expect(selector).toContainText(prefix)
  referenceNumbers.push(await selector.textContent())
})

Then('(the user )should see a reference number for their application', async function () {
  const selector = this.page.locator('//h1/following-sibling::div[1]/strong')
  await expect(selector).toBeVisible()
  referenceNumbers.push(await selector.textContent())
})

Then('(the user )should see claim reference number {string}', async function (claimNumberSuffix) {
  if (!referenceNumbers.current) {
    throw new Error('No reference number stored by earlier step')
  }

  const selector = this.page.locator('//h1/following-sibling::div[1]/strong')
  await expect(selector).toHaveText(`${referenceNumbers.current}${claimNumberSuffix}`)
})

Then('the task list completion summary should be hidden', async function () {
  await expect(this.page.getByRole('heading', { name: 'Application status', exact: true })).toHaveCount(0)
  await expect(this.page.getByText(/^You have completed \d+ of \d+ task pages\.$/)).toHaveCount(0)
})

Then('(the user )should see the following task list with questions', async function (dataTable) {
  const expectedGroupOfQuestions = []
  let group = null

  for (const [taskName, status] of dataTable.raw()) {
    if (!taskName) {
      continue
    }

    if (!status) {
      group = { groupName: taskName, tasks: [] }
      expectedGroupOfQuestions.push(group)
    } else {
      group.tasks.push({ taskName, status })
    }
  }

  const taskList = new TaskListPage(this.page)
  expect(await taskList.groupsOfQuestions()).toEqual(expectedGroupOfQuestions)
})

Then('(the user )should see {string} below the {string} task list heading', async function (hint, sectionName) {
  const taskList = new TaskListPage(this.page)
  const heading = this.page.getByRole('heading', { name: sectionName, exact: true })
  await expect(heading.locator('xpath=following-sibling::*[1]')).toHaveText(hint)
  const section = taskList.sectionList(sectionName)
  await expect(section).toHaveAccessibleDescription(hint)
  await expect(section.getByText(hint, { exact: true })).toHaveCount(0)
})

Then('(the user )should not see {string} below the {string} task list heading', async function (hint, sectionName) {
  const taskList = new TaskListPage(this.page)
  const heading = this.page.getByRole('heading', { name: sectionName, exact: true })
  const hintBelowHeading = heading
    .locator('xpath=following-sibling::*[1]')
    .and(this.page.getByText(hint, { exact: true }))
  await expect(hintBelowHeading).toHaveCount(0)
  await expect(taskList.sectionList(sectionName)).toHaveAccessibleDescription('')
})

Then('(the user )should see the following task {word}s in the same any-order group', async function (role, dataTable) {
  const group = this.page.locator('.app-task-list__group')
  await expect(group).toHaveCount(1)
  await expect(group).toHaveAccessibleName('You can complete these tasks in any order')
  await expect(group.getByRole(role)).toHaveText(dataTable.raw().flat())
})

Then('the task list should have no any-order task group', async function () {
  await expect(this.page.locator('.app-task-list__group')).toHaveCount(0)
})

Then('(the user )should see the following task list without questions', async function (dataTable) {
  const expectedTasks = dataTable.raw().map(([taskName, status]) => ({ taskName, status }))
  const taskList = new TaskListPage(this.page)
  expect(await taskList.tasksWithoutQuestions()).toEqual(expectedTasks)
})

Then('(the user )should see {string} as the selected radio option', async function (option) {
  await expect(
    this.page.locator(`//label[contains(text(),'${option}')]/preceding-sibling::input[@type='radio']`)
  ).toBeChecked()
})

Then('(the user )should see {string} selected for AutocompleteField {string}', async function (expectedOption, label) {
  const autocompleteField = new AutocompleteField(this.page, label)
  const actualOption = await autocompleteField.getSelectedOption()
  expect(actualOption).toEqual(expectedOption)
})

Then('(the user )should see button {string}', async function (text) {
  await expect(this.page.locator(`//button[contains(text(),'${text}')]`)).toBeVisible()
})

Then('(the user )should see a notification banner', async function () {
  await expect(this.page.locator('div.govuk-notification-banner')).toBeVisible()
})

Then('(the user )should see a notification banner saying {string}', async function (text) {
  await expect(this.page.locator('div.govuk-notification-banner')).toContainText(text)
})

Then('(the user )should see {string}', async function (text) {
  await expect(this.page.getByText(text, { exact: false }).first()).toBeVisible()
})

Then('(the user )should see full GOV.UK branding as a public beta service', async function () {
  await expect(this.page.locator('.govuk-header')).toBeVisible()
  await expect(this.page.locator('.defra-brand-bar')).toHaveCount(0)
  await expect(this.page.locator('html')).toHaveClass(/govuk-template--rebranded/)
})

Then('(the user )should see the non-production environment banner', async function () {
  await expect(this.page.getByTestId('environment-banner')).toBeVisible()
})

Then('(the user )should not see a notification banner', async function () {
  await expect(this.page.locator('div.govuk-notification-banner')).not.toBeVisible()
})

const expectFeedbackLink = async (page, selector, text, journey) => {
  const link = page.locator(selector, { hasText: text })
  await expect(link).toBeVisible()
  const href = await link.getAttribute('href')
  const params = new URL(href).searchParams
  expect(params.get('grant')).toBeTruthy()
  expect(params.get('url')).toBeTruthy()
  expect(params.get('journey')).toEqual(journey)
}

Then('(the user )should see a phase banner feedback link with journey {string}', async function (journey) {
  await expectFeedbackLink(this.page, '.govuk-phase-banner a.govuk-link', 'feedback', journey)
})

Then('(the user )should see a confirmation page feedback link with journey {string}', async function (journey) {
  await expectFeedbackLink(this.page, 'a.govuk-link', 'Give feedback on this service', journey)
})

Then('(the user )should see SBI {string} as the logged in organisation', async function (expectedSbi) {
  await expect(new DefraAccountBar(this.page).sbi).toHaveText(`Single business identifier (SBI): ${expectedSbi}`)
})

Then('(the user )should see the following account bar details', async function (dataTable) {
  const accountBar = new DefraAccountBar(this.page)
  const { ORGANISATION: organisation, SBI: sbi, NAME: name } = dataTable.rowsHash()
  await expect(accountBar.organisation).toContainText(organisation)
  await expect(accountBar.sbi).toHaveText(`Single business identifier (SBI): ${sbi}`)
  await expect(accountBar.user).toContainText(name)
  await expect(accountBar.signOutLink).toBeVisible()
})

Then('(the user )should not see organisation {string} in the account bar', async function (organisation) {
  await expect(new DefraAccountBar(this.page).organisation).not.toContainText(organisation)
})

Then('(the user )should not see user {string} in the account bar', async function (name) {
  await expect(new DefraAccountBar(this.page).user).not.toContainText(name)
})

Then('(the user )should see a total claim amount of {string}', async function (amount) {
  await expect(this.page.getByText(amount, { exact: false })).toBeVisible()
})

Then('(the user )should see the following organisation address', async function (dataTable) {
  const label = 'Organisation address'
  const expectedLines = dataTable.raw().map((row) => row[0].trim())
  const valueCell = this.page.locator(`//dt[normalize-space()='${label}']/following-sibling::dd[1]`)
  await expect(valueCell).toBeVisible()
  const actualText = (await valueCell.innerText()).trim()
  const actualLines = actualText
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  expect(actualLines).toEqual(expectedLines)
})

Then('(the user )should see the following error messages', async function (dataTable) {
  const expectedLines = dataTable.raw().map((row) => row[0].trim())
  const errorSummary = this.page.locator('.govuk-error-summary').first()
  await expect(errorSummary).toBeVisible()
  const actualText = (await errorSummary.locator('.govuk-error-summary__list').innerText()).trim()
  const actualLines = actualText
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  expect(actualLines).toEqual(expectedLines)
})
