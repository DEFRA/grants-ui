import { BaseError } from './BaseError.js'
import { LogCodes } from '../../helpers/logging/log-codes.js'

export class ApplicationStageError extends BaseError {
  logCode = LogCodes.SYSTEM.CLIENT_ERROR

  /**
   * @param {import('./BaseError.js').BaseErrorArgs} details
   * @param {{ method: string, path: string }} request
   */
  constructor(details, request) {
    super({ ...details, statusCode: details.status, method: request.method.toUpperCase(), path: request.path })
  }
}
