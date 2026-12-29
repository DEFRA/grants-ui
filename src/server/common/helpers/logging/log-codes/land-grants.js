import { maskCrn } from '~/src/server/common/helpers/logging/mask-crn.js'

/**
 * @type {Object<string, import('./definition.js').LogCodesDefinition>}
 */
export const LAND_GRANTS = {
  LAND_GRANT_APPLICATION_STARTED: {
    level: 'info',
    messageFunc: (messageOptions) => `Land grant application started for CRN=${maskCrn(messageOptions.userId)}`
  },
  LAND_GRANT_APPLICATION_SUBMITTED: {
    level: 'info',
    messageFunc: (messageOptions) =>
      `Land grant application submitted for CRN=${maskCrn(messageOptions.userId)}, referenceNumber=${messageOptions.referenceNumber}`
  },
  LAND_GRANT_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Land grant processing error for CRN=${maskCrn(messageOptions.userId)}: ${messageOptions.errorMessage}`
  },
  NO_LAND_PARCELS_FOUND: {
    level: 'warn',
    messageFunc: (messageOptions) => `No land parcels found for sbi=${messageOptions.sbi}`
  },
  NO_ACTIONS_FOUND: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `No actions found | parcelId: ${messageOptions.parcelId} | sheetId: ${messageOptions.sheetId}`
  },
  VALIDATE_APPLICATION_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Error validating application: ${messageOptions.errorMessage} | statusCode: ${messageOptions.statusCode ?? 'unknown'} | sbi: ${messageOptions.sbi} | parcelId: ${messageOptions.parcelId} | sheetId: ${messageOptions.sheetId} | selectedActions: ${JSON.stringify(messageOptions.selectedActions)}`
  },
  FETCH_ACTIONS_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Error fetching actions: ${messageOptions.errorMessage} | statusCode: ${messageOptions.statusCode ?? 'unknown'} | sbi: ${messageOptions.sbi} | parcelId: ${messageOptions.parcelId} | sheetId: ${messageOptions.sheetId}`
  },
  FARM_DETAILS_MISSING_FIELDS: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `Missing farm contact details for sbi: ${messageOptions.sbi} | fields: ${messageOptions.missingFields.join(', ')}`
  },
  UNAUTHORISED_PARCEL: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Land parcel doesn't belong to sbi=${messageOptions.sbi} | selectedLandParcel: ${messageOptions.selectedLandParcel} | landParcelsForSbi=${JSON.stringify(messageOptions.landParcelsForSbi)}`
  },
  API_REQUEST: {
    level: 'info',
    messageFunc: (messageOptions) =>
      `Land Grants API request | endpoint: ${messageOptions.endpoint} | url: ${messageOptions.url}`
  },
  CONTRACT_MISMATCH: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Land Grants API ${messageOptions.direction} does not match the published contract | endpoint: ${messageOptions.endpoint} | contractPath: ${messageOptions.template ?? 'none'} | upstreamStatus: ${messageOptions.upstreamStatus ?? 'n/a'} | errorCount: ${messageOptions.errorCount} | errors: ${JSON.stringify(messageOptions.errors)}`
  },
  PARCEL_AUTH_CHECK_FAILED: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Parcel auth check could not resolve an authorised parcel list | sbi: ${messageOptions.sbi} | method: ${messageOptions.method} | path: ${messageOptions.path} | requestedParcelIds: ${JSON.stringify(messageOptions.requestedParcelIds)}`
  }
}
