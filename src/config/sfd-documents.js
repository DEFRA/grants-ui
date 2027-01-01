import convict from 'convict'

/**
 * Configuration for uploading supporting documents through the Single Front Door (SFD)
 * fcp-sfd-object-processor. See docs/SFD-DOCUMENT-UPLOAD-POC.md.
 */
const sfdDocuments = convict({
  apiUrl: {
    doc: 'Base URL of the fcp-sfd-object-processor API (without the /api/v1 suffix)',
    format: String,
    default: '',
    env: 'SFD_OBJECT_PROCESSOR_URL'
  },
  serviceName: {
    doc: 'Value sent as the mandatory `service` metadata field. The object processor currently only accepts "fcp-sfd-frontend" or "rps-portal", so a Grants value must be added to its allowlist before production.',
    format: String,
    default: 'fcp-sfd-frontend',
    env: 'SFD_DOCUMENTS_SERVICE_NAME'
  },
  requestTimeoutMs: {
    doc: 'Timeout in milliseconds for each request to the object processor',
    format: 'nat',
    default: 10000,
    env: 'SFD_OBJECT_PROCESSOR_TIMEOUT_MS'
  },
  auth: {
    enabled: {
      doc: 'Send an AWS Cognito client-credentials bearer token to the object processor. Disabled locally, where the object processor runs with auth off.',
      format: Boolean,
      default: false,
      env: 'SFD_OBJECT_PROCESSOR_AUTH_ENABLED'
    },
    tokenUrl: {
      doc: 'AWS Cognito OAuth2 token endpoint, e.g. https://<domain>.auth.eu-west-2.amazoncognito.com/oauth2/token',
      format: String,
      default: '',
      env: 'SFD_OBJECT_PROCESSOR_COGNITO_TOKEN_URL'
    },
    clientId: {
      doc: 'Cognito app client ID allowlisted by the object processor (AUTH_COGNITO_CLIENT_IDS)',
      format: String,
      default: '',
      env: 'SFD_OBJECT_PROCESSOR_COGNITO_CLIENT_ID'
    },
    clientSecret: {
      doc: 'Cognito app client secret',
      format: String,
      default: '',
      env: 'SFD_OBJECT_PROCESSOR_COGNITO_CLIENT_SECRET',
      sensitive: true
    },
    scope: {
      doc: 'Optional space separated OAuth2 scopes requested with the token',
      format: String,
      default: '',
      env: 'SFD_OBJECT_PROCESSOR_COGNITO_SCOPE'
    }
  },
  uploadProxy: {
    enabled: {
      doc: 'Proxy browser uploads on /upload-and-scan/{uploadId} to CDP Uploader. Local development only: in CDP environments the platform routes this path to CDP Uploader.',
      format: Boolean,
      default: false,
      env: 'SFD_UPLOAD_PROXY_ENABLED'
    },
    uploaderUrl: {
      doc: 'CDP Uploader base URL used by the local upload proxy',
      format: String,
      default: 'http://localhost:7337',
      env: 'SFD_UPLOAD_PROXY_UPLOADER_URL'
    },
    maxBytes: {
      doc: 'Maximum multipart payload size accepted by the local upload proxy',
      format: 'nat',
      default: 104857600,
      env: 'SFD_UPLOAD_PROXY_MAX_BYTES'
    }
  }
})

export default sfdDocuments
