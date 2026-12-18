import { maskCrn } from '~/src/server/common/helpers/logging/mask-crn.js'

/**
 * @type {Object<string, import('./definition.js').LogCodesDefinition>}
 */
export const SYSTEM = {
  ROUTING_DEFINITION_FALLBACK: {
    level: 'warn',
    messageFunc: (details) =>
      `Unable to load routing definition; using state read: grantCode=${details.grantCode}, error=${details.errorMessage}`
  },
  GENERIC_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) => `An error occurred: ${messageOptions.errorMessage}`
  },
  VIEW_DEBUG: {
    level: 'debug',
    messageFunc: (messageOptions) =>
      `View path debug: currentFile=${messageOptions.currentFilePath}, isBuilt=${messageOptions.isRunningBuiltCode}, basePath=${messageOptions.basePath}, workingDir=${messageOptions.processWorkingDir}, pathsResolved=${messageOptions.resolvedViewPaths?.length || 0}`
  },
  VIEW_PATH_CHECK: {
    level: 'debug',
    messageFunc: (messageOptions) =>
      `View path ${messageOptions.index}: path=${messageOptions.path}, exists=${messageOptions.exists}, isAbsolute=${messageOptions.isAbsolute}`
  },
  ENV_CONFIG_DEBUG: {
    level: 'debug',
    messageFunc: (messageOptions) =>
      `Environment configuration: ${messageOptions.configType} - ${JSON.stringify(messageOptions.configValues)}`
  },
  SERVER_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) => {
      const suffix =
        messageOptions.upstreamStatus !== undefined && messageOptions.upstreamStatus !== null
          ? ` | upstreamStatus=${messageOptions.upstreamStatus}`
          : ''
      return `Server error occurred: ${messageOptions.errorMessage}${suffix}`
    }
  },
  CLIENT_ERROR: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `Client error: status=${messageOptions.statusCode} ${messageOptions.method} ${messageOptions.path} - ${messageOptions.errorMessage}`
  },
  STARTUP_PHASE: {
    level: 'info',
    messageFunc: (messageOptions) => `Startup phase: ${messageOptions.phase} - ${messageOptions.status}`
  },
  OUTBOUND_TRACING_ALLOWLIST: {
    level: 'info',
    messageFunc: (messageOptions) =>
      `Outbound request tracing: traced=${messageOptions.traced?.join(', ') || 'none'} | notConfigured=${messageOptions.notConfigured?.join(', ') || 'none'}`
  },
  PLUGIN_REGISTRATION: {
    level: 'debug',
    messageFunc: (messageOptions) => `Plugin registration: ${messageOptions.pluginName} - ${messageOptions.status}`
  },
  SYSTEM_STARTUP: {
    level: 'info',
    messageFunc: (messageOptions) => `System startup completed on port=${messageOptions.port}`
  },
  SYSTEM_SHUTDOWN: {
    level: 'info',
    messageFunc: () => 'System shutdown initiated'
  },
  EXTERNAL_API_CALL: {
    level: 'info',
    messageFunc: (messageOptions) =>
      `External API call to ${messageOptions.endpoint} for CRN=${maskCrn(messageOptions.userId)}`
  },
  EXTERNAL_API_CALL_DEBUG: {
    level: 'debug',
    messageFunc: (messageOptions) =>
      `External ${messageOptions.method} to ${new URL(messageOptions.endpoint).pathname} (${maskCrn(messageOptions.identity)})`
  },
  EXTERNAL_API_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) => {
      const parts = [`External API error for ${messageOptions.endpoint}`]
      if (messageOptions.service) {
        parts.push(`service=${messageOptions.service}`)
      }
      if (messageOptions.upstreamStatus !== undefined && messageOptions.upstreamStatus !== null) {
        parts.push(`upstreamStatus=${messageOptions.upstreamStatus}`)
      }
      if (messageOptions.attempts !== undefined && messageOptions.attempts !== null) {
        parts.push(`attempts=${messageOptions.attempts}`)
      }
      return `${parts.join(' | ')}: ${messageOptions.errorMessage}`
    }
  },
  GAS_ACTION_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Error invoking GAS action ${messageOptions.action} for grant ${messageOptions.grantCode}: ${messageOptions.errorMessage}`
  },
  GRANT_SCORING_SERVICE_ACTION_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Error invoking grant scoring action ${messageOptions.action} for grant ${messageOptions.grantCode}: ${messageOptions.errorMessage}`
  },
  BACKEND_AUTH_CONFIG_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Backend auth configuration invalid | missingKeys=${messageOptions.missingKeys?.join(', ') || 'unknown'}`
  },
  RELATIONSHIP_PARSE_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `extractFarmDetails: Invalid relationship format | relationships="${messageOptions.relationships}" | reason=${messageOptions.reason}`
  },
  CONFIG_MISSING: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Missing required configuration: ${messageOptions?.missing?.join(', ') || 'unknown'}`
  },
  CONFIG_INVALID: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Invalid configuration, key "${messageOptions.key}" is missing or invalid: ${messageOptions.value}`
  },
  INVALID_REDIRECT_RULES: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Invalid redirect rules in form "${messageOptions.formName}" | reason=${messageOptions.reason}`
  },
  INVALID_APPLICATION_WINDOW: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Invalid application window in form "${messageOptions.formName}" | closesAt=${messageOptions.closesAt}`
  },
  CONSOLIDATED_VIEW_API_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) => {
      const base = `Unexpected error fetching business data from Consolidated View API | sbi=${messageOptions.sbi || 'unknown'} | status=${messageOptions.statusCode || 'unknown'} | error=${messageOptions.errorMessage}`
      return messageOptions.responseBody ? `${base} | responseBody=${messageOptions.responseBody}` : base
    }
  },
  CONSOLIDATED_VIEW_SUCCESS: {
    level: 'info',
    messageFunc: (messageOptions) => `Consolidated View API request successful | sbi=${messageOptions.sbi || 'unknown'}`
  },
  CONSOLIDATED_VIEW_PARTIAL_SUCCESS: {
    level: 'info',
    messageFunc: (messageOptions) =>
      `Partial success from Consolidated View API | sbi=${messageOptions.sbi || 'unknown'} | failedPaths=${messageOptions.failedPaths} | status=${messageOptions.statusCode || 'unknown'}`
  },
  CONSOLIDATED_VIEW_ADDRESS_FORMAT: {
    level: 'info',
    messageFunc: (messageOptions) =>
      `Address format for sbi=${messageOptions.sbi} is ${messageOptions.uprn ? 'structured' : 'unstructured'}, uprn=${messageOptions.uprn || 'not set'}`
  },
  SESSION_STATE_CLEAR_FAILED: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Failed to clear application state for slug=${messageOptions.slug}, sessionKey=${messageOptions.sessionKey}, error=${messageOptions.errorMessage}`
  },
  ACCOUNT_BAR_CACHE_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) => `Unable to access the account bar session cache: ${messageOptions.errorMessage}`
  },
  SESSION_STATE_KEY_PARSE_FAILED: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Failed to parse session key: error=${messageOptions.errorMessage}, path=${messageOptions.requestPath}`
  },
  SESSION_STATE_FETCH_FAILED: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Failed to fetch saved state: sessionKey=${messageOptions.sessionKey}, error=${messageOptions.errorMessage}, path=${messageOptions.requestPath}`
  },
  STATE_SIZE_EXCEEDED: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `State payload size ${messageOptions.size} bytes exceeds limit of ${messageOptions.limit} bytes for sessionKey=${messageOptions.sessionKey}`
  },
  CHECK_DETAILS_TERMINAL_PAGE_INJECTED: {
    level: 'info',
    messageFunc: (messageOptions) =>
      `ensureUpdateDetailsPage: Check details terminal page for grantCode=${messageOptions.grantCode || 'unknown'} injected into model`
  },
  PAGES_NOT_INITIALISED: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `ensureUpdateDetailsPage: model.pages is empty for grantCode=${messageOptions.grantCode || 'unknown'} — pages may not have been initialised yet. If the forms engine has changed to async page initialisation, the queueMicrotask timing assumption no longer holds.`
  },
  CSP_SFD_UPDATE_URL_INVALID: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Content-Security-Policy: SFD is enabled but externalLinks.sfd.updateUrl is not a valid URL (value=${messageOptions.sfdUpdateUrl}); form-action left as 'self' so the SFD redirect will be blocked by the browser`
  },
  SFD_UPDATE_URL_MISSING_ON_REDIRECT: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `check-details: SFD is enabled but externalLinks.sfd.updateUrl is missing or invalid (value=${messageOptions.updateUrl}); falling through to the update-details page instead of redirecting to SFD`
  },
  SFD_HOME_URL_MISSING_ON_REDIRECT: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `home: SFD is enabled but externalLinks.sfd.homeUrl is missing or invalid (value=${messageOptions.homeUrl}); falling through to the tactical grants landing page instead of redirecting to SFD`
  },
  GRANTS_SHUTTERED: {
    level: 'info',
    messageFunc: (messageOptions) =>
      `shutter: grants shuttered by SHUTTER_ENABLED_SLUGS: ${messageOptions.slugs.join(', ')}`
  },
  SHUTTER_GRANT_NAME_UNAVAILABLE: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `shutter: unable to load the grant name; showing the shutter page without it: grantCode=${messageOptions.grantCode}, error=${messageOptions.errorMessage}`
  },
  SFD_HOME_URL_MISSING_ON_SHUTTER: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `shutter: SFD is enabled but externalLinks.sfd.homeUrl is missing or invalid (value=${messageOptions.homeUrl}); linking the shutter page to the Grants UI home page instead of SFD`
  },
  LAND_MAPS_API_KEY_MISSING: {
    level: 'error',
    messageFunc: () =>
      `map: maps.land.apiKey (LAND_MAPS_API_KEY) is not set; every /api/map/os-tiles request will fail as a 401 from OS with no diagnostic`
  },
  ENTRA_TOKEN_REFRESH_ATTEMPT: {
    level: 'info',
    messageFunc: (messageOptions) => `Entra token refresh: requesting token via authMethod=${messageOptions.authMethod}`
  },
  ENTRA_WEB_IDENTITY_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Entra token refresh: failed to obtain a Web Identity token from AWS STS (audience=${messageOptions.audience}) | error=${messageOptions.errorMessage}`
  },
  ENTRA_TOKEN_ENDPOINT_ERROR: {
    level: 'error',
    messageFunc: (messageOptions) =>
      `Entra token refresh: POST to token endpoint failed | authMethod=${messageOptions.authMethod} | status=${messageOptions.status || 'unknown'} | error=${messageOptions.errorMessage}`
  },
  ENTRA_TOKEN_REFRESH_SUCCESS: {
    level: 'info',
    messageFunc: (messageOptions) => `Entra token refresh succeeded via authMethod=${messageOptions.authMethod}`
  },
  OUTBOUND_CALL_METRICS_FAILED: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `Outbound call metrics: failed to handle ${messageOptions.channel} event; metric not recorded | error=${messageOptions.errorMessage}`
  },
  SFD_DOCUMENT_UPLOAD_INITIATED: {
    level: 'info',
    messageFunc: (messageOptions) =>
      `SFD document upload initiated | uploadId=${messageOptions.uploadId} | documentType=${messageOptions.documentType} | path=${messageOptions.path}`
  },
  SFD_DOCUMENT_UPLOAD_ACCEPTED: {
    level: 'info',
    messageFunc: (messageOptions) =>
      `SFD document upload accepted | uploadId=${messageOptions.uploadId} | files=${messageOptions.fileCount}`
  },
  SFD_DOCUMENT_UPLOAD_REJECTED: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `SFD document upload rejected | uploadId=${messageOptions.uploadId} | stage=${messageOptions.stage} | reason=${messageOptions.errorMessage}`
  },
  SFD_DOCUMENT_UPLOAD_TIMEOUT: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `SFD document upload still processing after polling | uploadId=${messageOptions.uploadId} | stage=${messageOptions.stage} | attempts=${messageOptions.attempts}`
  },
  SFD_DOCUMENT_DOWNLOAD_ISSUED: {
    level: 'info',
    messageFunc: (messageOptions) => `SFD document pre-signed URL issued | fileId=${messageOptions.fileId}`
  },
  SFD_DOCUMENT_REMOVED: {
    level: 'info',
    messageFunc: (messageOptions) =>
      `SFD document removed | fileId=${messageOptions.fileId} | path=${messageOptions.path}`
  },
  SFD_DOCUMENTS_SUBMITTED: {
    level: 'info',
    messageFunc: (messageOptions) =>
      `SFD documents submitted | submissionId=${messageOptions.submissionId} | filesReleased=${messageOptions.filesReleased} | alreadySubmitted=${messageOptions.alreadySubmitted}`
  },
  SFD_DOCUMENTS_REMOVAL_UNCONFIRMED: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `SFD document submission not attempted, a removal is unconfirmed | pages=${messageOptions.pages}`
  },
  SFD_DOCUMENTS_RELEASE_MISMATCH: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `SFD released files that differ from the application's documents | submissionId=${messageOptions.submissionId} | unexpected=${messageOptions.unexpected} | missing=${messageOptions.missing}`
  },
  SFD_DOCUMENT_DOWNLOAD_DENIED: {
    level: 'warn',
    messageFunc: (messageOptions) =>
      `SFD document download denied, file is not part of this application | fileId=${messageOptions.fileId} | path=${messageOptions.path}`
  }
}
