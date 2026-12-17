import { BaseError } from '~/src/server/common/utils/errors/BaseError.js'
import { LogCodes } from '~/src/server/common/helpers/logging/log-codes.js'

/**
 * A user asked for an SFD document that is not part of their application, or that the
 * object processor cannot (yet) serve. Rendered as a 404 so file IDs cannot be probed.
 */
export class SfdDocumentAccessError extends BaseError {
  logCode = LogCodes.SYSTEM.SFD_DOCUMENT_DOWNLOAD_DENIED
}
