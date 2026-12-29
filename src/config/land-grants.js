// istanbul ignore file

import convict from 'convict'
import 'dotenv/config'

/**
 * @typedef {object} LandGrantsConfig
 * @property {string} grantCode
 * @property {string} grantsServiceApiEndpoint
 * @property {string} authToken
 * @property {string} encryptionKey
 * @property {boolean} enableSSSIFeature
 * @property {boolean} enableHeferFeature
 * @property {boolean} enablePrintApplication
 * @property {boolean} enableMapActionCount
 * @property {'off' | 'log' | 'strict'} contractValidation
 */

const landGrants = convict({
  grantsServiceApiEndpoint: {
    format: String,
    default: '',
    env: 'LAND_GRANTS_API_URL'
  },
  authToken: {
    doc: 'Bearer token for authenticating with Land Grants Api',
    format: String,
    default: '',
    env: 'LAND_GRANTS_API_AUTH_TOKEN',
    sensitive: true
  },
  encryptionKey: {
    doc: 'Encryption key for securing bearer token transmission',
    format: String,
    default: '',
    env: 'LAND_GRANTS_API_ENCRYPTION_KEY',
    sensitive: true
  },
  enableSSSIFeature: {
    doc: 'Enable SSSI feature from 22/01/2026',
    format: Boolean,
    default: false,
    env: 'ENABLE_LAND_GRANT_SSSI_20260122'
  },
  enableHeferFeature: {
    doc: 'Enable Hefer feature from 19/02/2026',
    format: Boolean,
    default: false,
    env: 'ENABLE_LAND_GRANT_HEFER_20260219'
  },
  enableMapActionCount: {
    doc: 'Fetch and display available action counts on map load',
    format: Boolean,
    default: false,
    env: 'ENABLE_LAND_GRANT_MAP_ACTION_COUNT'
  },
  contractValidation: {
    doc: 'Validate Land Grants API requests and responses against @defra/land-grants-contract-schemas: off, log (log mismatches at error level) or strict (throw on mismatch; for local and acceptance test runs)',
    format: ['off', 'log', 'strict'],
    default: 'log',
    env: 'LAND_GRANTS_CONTRACT_VALIDATION'
  }
})

landGrants.validate({ allowed: 'strict' })

export default landGrants
