import { Given, Then } from '@cucumber/cucumber'
import expect from '../support/expect.js'
import { transformStepArgument } from '../utils/step-argument-transformation.js'
import Backend from '../utils/backend.js'
import Mongo from '../utils/mongo.js'
import referenceNumbers from '../utils/reference-number-store.js'

Given('there is no application data for SBI {string} and grant {string}', async function (sbi, grantCode) {
  await Backend.clearTestData(sbi, grantCode)
})

Given(
  'there is no application lock for CRN {string} and SBI {string} and grant {string}',
  async function (crn, sbi, grantCode) {
    await Backend.deleteLock(crn, sbi, grantCode)
  }
)

Then(
  'there should be application state stored for CRN {string} and SBI {string} and grant {string}',
  async function (crn, sbi, grantCode) {
    await Backend.getState(crn, sbi, grantCode)
  }
)

Then(
  'the following application state should be stored for CRN {string} and SBI {string} and grant {string}',
  async function (crn, sbi, grantCode, dataTable) {
    const state = (await Backend.getState(crn, sbi, grantCode)).state
    for (const row of dataTable.hashes()) {
      const storedValue = row.FIELD.split('.').reduce((value, key) => value?.[key], state)
      expect(String(storedValue)).toEqual(transformStepArgument(row.VALUE))
    }
  }
)

Then(
  'the claim {string} for CRN {string} and SBI {string} and grant {string} should have status {string}',
  async function (claimNumberSuffix, crn, sbi, grantCode, status) {
    if (!referenceNumbers.current) {
      throw new Error('No reference number stored by earlier step')
    }

    const state = (await Backend.getState(crn, sbi, grantCode)).state
    const claims = Array.isArray(state.claims) ? state.claims : []
    const claimNumber = `${referenceNumbers.current}${claimNumberSuffix}`
    const claim = claims.find((c) => c.claimNumber === claimNumber)

    expect(claim).toBeTruthy()
    expect(claim.status).toEqual(status)
  }
)

Then(
  'the following application submissions should be stored for CRN {string} and SBI {string} and grant {string}',
  async function (crn, sbi, grantCode, dataTable) {
    const submissions = await Backend.getSubmissions(crn, sbi, grantCode)
    dataTable.hashes().forEach((row, i) => {
      expect(submissions[i].referenceNumber).toEqual(transformStepArgument(row['REFERENCE NUMBER']))
      if (row['PREVIOUS REFERENCE NUMBER']) {
        expect(submissions[i].previousReferenceNumber).toEqual(transformStepArgument(row['PREVIOUS REFERENCE NUMBER']))
      }
      expect(submissions[i].crn).toEqual(row.CRN)
    })
  }
)

Then(
  'the grants-ui application status for CRN {string} and SBI {string} and grant {string} should (still )be {string}',
  async function (crn, sbi, grantCode, status) {
    const application = (await Backend.getState(crn, sbi, grantCode)).state
    expect(application.applicationStatus).toEqual(status)
  }
)

Then(
  'the grants-ui application statuses for SBI {string} and grant {string} should be',
  async function (sbi, grantCode, dataTable) {
    const statuses = await Mongo.getApplicationStatusesByReference(sbi, grantCode)
    for (const row of dataTable.hashes()) {
      const reference = transformStepArgument(row.REFERENCE).trim().toUpperCase()
      expect(statuses.has(reference), `No application state found for reference ${reference}`).toBe(true)
      // An empty STATUS is an application with no status yet: a draft.
      expect(statuses.get(reference), `Application status for reference ${reference}`).toEqual(row.STATUS ?? '')
    }
  }
)

Given(
  'the application status in the backend for CRN {string} and SBI {string} and grant {string} is now {string}',
  async function (crn, sbi, grantCode, applicationStatus) {
    await Mongo.setApplicationStatus(crn, sbi, grantCode, applicationStatus)
  }
)
