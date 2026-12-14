import { createRequire } from 'module'
import { Given, Then, Before, After } from '@cucumber/cucumber'
import expect from '../support/expect.js'
import Ajv from 'ajv/dist/2020.js'
import Gas from '../utils/gas.js'
import referenceNumbers from '../utils/reference-number-store.js'
import expectationIds from '../utils/expectation-id-store.js'
import { transformStepArgument } from '../utils/step-argument-transformation.js'

const require = createRequire(import.meta.url)

const schemas = {
  'example-grant-with-auth': require('../../schemas/example-grant-with-auth-submission.schema.json')
}

Before(async function () {
  const expectationId = await Gas.setDefaultStatusQuery404Response()
  expectationIds.push(expectationId)
})

After(async function () {
  for (const expectationId of expectationIds.all) {
    await Gas.clearExpectation(expectationId)
  }
})

Given(
  'the next application submitted to GAS for SBI {string} will return HTTP {int} {string} for {int} requests',
  async function (sbi, httpStatusCode, errorText, times) {
    const expectationId = await Gas.setApplicationSubmissionResponse(sbi, httpStatusCode, errorText, times)
    expectationIds.push(expectationId)
  }
)

Given('the application status in GAS is now {string}', async function (gasStatus) {
  if (!referenceNumbers.current) {
    throw new Error('No reference number stored by earlier step')
  }

  const expectationId = await Gas.setStatusQueryResponse(referenceNumbers.current, gasStatus)
  expectationIds.push(expectationId)
})

Given(
  'the application status in GAS for reference number {string} is now {string}',
  async function (referenceNumber, gasStatus) {
    const expectationId = await Gas.setStatusQueryResponse(transformStepArgument(referenceNumber).trim(), gasStatus)
    expectationIds.push(expectationId)
  }
)

Given('the application status will be {string} immediately after the next submission', async function (gasStatus) {
  if (!referenceNumbers.current) {
    throw new Error('No reference number stored by earlier step')
  }

  const expectationId = await Gas.setStatusQueryResponse(referenceNumbers.current, gasStatus)
  expectationIds.push(expectationId)
})

Then(
  'the reference number along with SBI {string} and CRN {string} should be submitted to GAS',
  async function (sbi, crn) {
    if (!referenceNumbers.current) {
      throw new Error('No reference number stored by earlier step')
    }

    const request = await Gas.getApplicationSubmission(referenceNumbers.current)
    expect(request).toBeDefined()
    expect(request.body.json.metadata.clientRef).toEqual(referenceNumbers.current.toLowerCase())
    expect(request.body.json.metadata.sbi).toEqual(sbi)
    expect(request.body.json.metadata.crn).toEqual(crn)
    expect(request.body.json.metadata.configVersion).toMatch(/^\d+\.\d+\.\d+$/)
    expect(request.body.json.answers.referenceNumber).toEqual(referenceNumbers.current)
  }
)

Then(
  'the phase application {string} should be submitted to GAS as part of application {string}',
  async function (phaseReference, applicationReference) {
    const request = await Gas.getPhaseApplicationSubmission(transformStepArgument(phaseReference).trim())
    expect(request).toBeDefined()
    expect(request.body.json.metadata.clientRef).toEqual(
      transformStepArgument(applicationReference).trim().toLowerCase()
    )
    expect(request.body.json.metadata).not.toHaveProperty('previousClientRef')
  }
)

Then('the GAS submission should contain applicant business address', async function (dataTable) {
  if (!referenceNumbers.current) {
    throw new Error('No reference number stored by earlier step')
  }

  const request = await Gas.getApplicationSubmission(referenceNumbers.current)
  expect(request).toBeDefined()

  const actualAddress = request.body.json.answers.applicant?.business?.address
  expect(actualAddress).toBeDefined()

  for (const [field, expectedValue] of dataTable.raw()) {
    expect(actualAddress[field]).toEqual(expectedValue)
  }
})

Then('the GAS submission should contain the following answers', async function (dataTable) {
  if (!referenceNumbers.current) {
    throw new Error('No reference number stored by earlier step')
  }

  const request = await Gas.getApplicationSubmission(referenceNumbers.current)
  expect(request).toBeDefined()

  const parse = (value) => {
    try {
      return JSON.parse(value)
    } catch {
      return value
    }
  }

  for (const { FIELD, VALUE } of dataTable.hashes()) {
    expect(request.body.json.answers[FIELD]).toEqual(parse(VALUE))
  }
})

Then('the GAS submission should be valid against the {string} schema', async function (schemaName) {
  if (!referenceNumbers.current) {
    throw new Error('No reference number stored by earlier step')
  }

  const schema = schemas[schemaName]
  if (!schema) {
    throw new Error(`No schema registered for '${schemaName}'`)
  }

  const request = await Gas.getApplicationSubmission(referenceNumbers.current)
  expect(request).toBeDefined()

  const ajv = new Ajv({ strict: false, allErrors: true, formats: { 'date-time': true } })
  const validate = ajv.compile(schema)
  const valid = validate(request.body.json.answers)
  if (!valid) {
    throw new Error(`GAS submission answers failed schema validation:\n${JSON.stringify(validate.errors, null, 2)}`)
  }
})

Then(
  'the claim {string} for CRN {string} and SBI {string} should be submitted to GAS',
  async function (claimNumberSuffix, crn, sbi) {
    if (!referenceNumbers.current) {
      throw new Error('No reference number stored by earlier step')
    }

    const claimNumber = `${referenceNumbers.current}${claimNumberSuffix}`
    const request = await Gas.getClaimSubmission(referenceNumbers.current, claimNumber)
    expect(request).toBeDefined()
    expect(request.body.json.metadata.clientRef).toEqual(referenceNumbers.current.toLowerCase())
    expect(request.body.json.metadata.sbi).toEqual(sbi)
    expect(request.body.json.metadata.crn).toEqual(crn)
    expect(request.body.json.metadata.configVersion).toMatch(/^\d+\.\d+\.\d+$/)
    expect(request.body.json.metadata.clientClaimRef).toEqual(claimNumber.toLowerCase())
    expect(request.body.json.claim).toEqual({
      entitlementId: '000000000000000000000001',
      totalClaimAmountPence: 255330,
      quantity: 85.1099
    })
  }
)

Then(
  'the reference number and previous reference number along with SBI {string} and CRN {string} should be submitted to GAS',
  async function (sbi, crn) {
    if (!referenceNumbers.current) {
      throw new Error('No reference number stored by earlier step')
    }

    if (!referenceNumbers.previous) {
      throw new Error('No previous reference number stored by earlier step')
    }

    const request = await Gas.getApplicationSubmission(referenceNumbers.current)
    expect(request).toBeDefined()
    expect(request.body.json.metadata.clientRef).toEqual(referenceNumbers.current.toLowerCase())
    expect(request.body.json.metadata.previousClientRef).toEqual(referenceNumbers.previous.toLowerCase())
    expect(request.body.json.metadata.sbi).toEqual(sbi)
    expect(request.body.json.metadata.crn).toEqual(crn)
    expect(request.body.json.metadata.configVersion).toMatch(/^\d+\.\d+\.\d+$/)
    expect(request.body.json.answers.referenceNumber).toEqual(referenceNumbers.current)
  }
)

Then('the GAS submission should include the x-cdp-request-id header', async function () {
  if (!referenceNumbers.current) {
    throw new Error('No reference number stored by earlier step')
  }

  const request = await Gas.getApplicationSubmission(referenceNumbers.current)
  expect(request).toBeDefined()

  const headers = Array.isArray(request.headers)
    ? Object.fromEntries(request.headers.map(({ name, values }) => [name, values]))
    : (request.headers ?? {})
  const values = Object.entries(headers).find(([name]) => name.toLowerCase() === 'x-cdp-request-id')?.[1]
  expect(values).toEqual([this.cdpRequestId])
})
