import { BaseError } from '~/src/server/common/utils/errors/BaseError.js'
import { LogCodes } from '~/src/server/common/helpers/logging/log-codes.js'

/**
 * Failure calling the Single Front Door fcp-sfd-object-processor (document upload) API
 * or obtaining the Cognito token used to call it.
 */
export class SfdDocumentsServiceError extends BaseError {
  logCode = LogCodes.SYSTEM.EXTERNAL_API_ERROR
}
