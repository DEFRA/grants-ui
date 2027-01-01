// istanbul ignore file

import convict from 'convict'
import 'dotenv/config'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import defraId from './defra-id.js'
import landGrants from './land-grants.js'
import agreements from './agreements.js'
import externalLinks from './external-links.js'
import sfdDocuments from './sfd-documents.js'
import { sessionSchema } from './session.js'
import { redisSchema } from './redis.js'
import { devToolsSchema } from './dev-tools.js'
import { validateBackendAuthConfig } from './validate-backend-auth.js'
import { validateConsolidatedViewAuthConfig } from './validate-consolidated-view-auth.js'

const dirname = path.dirname(fileURLToPath(import.meta.url))

const oneHourMs = 3600000
const fourHoursMs = oneHourMs * 4
const oneWeekMs = 604800000

const isProduction = process.env.NODE_ENV === 'production'
const isTest = process.env.NODE_ENV === 'test'
const isDevelopment = process.env.NODE_ENV === 'development'

const convictConfig = {
  serviceVersion: {
    doc: 'The service version, this variable is injected into your docker container in CDP environments',
    format: String,
    nullable: true,
    default: null,
    env: 'SERVICE_VERSION'
  },
  env: {
    doc: 'The application environment.',
    format: ['production', 'development', 'test'],
    default: 'development',
    env: 'NODE_ENV'
  },
  cdpEnvironment: {
    doc: 'The CDP environment the app is currently in, with the addition of "local"',
    format: ['local', 'infra-dev', 'management', 'dev', 'test', 'perf-test', 'ext-test', 'prod'],
    default: 'local',
    env: 'ENVIRONMENT'
  },
  port: {
    doc: 'The port to bind.',
    format: 'port',
    default: 3000,
    env: 'PORT'
  },
  baseUrl: {
    doc: 'Base URL for the application',
    format: String,
    default: '',
    env: 'APP_BASE_URL'
  },
  staticCacheTimeout: {
    doc: 'Static cache timeout in milliseconds',
    format: Number,
    default: oneWeekMs,
    env: 'STATIC_CACHE_TIMEOUT'
  },
  gitRepositoryName: {
    doc: 'The name of the git repository which is used for logging events',
    format: String,
    default: 'grants-ui'
  },
  serviceName: {
    doc: 'Applications Service Name',
    format: String,
    default: 'Farm and Land Service',
    env: 'SERVICE_NAME'
  },
  root: {
    doc: 'Project root',
    format: String,
    default: path.resolve(dirname, '../..')
  },
  assetPath: {
    doc: 'Asset path',
    format: String,
    default: '/public',
    env: 'ASSET_PATH'
  },
  isProduction: {
    doc: 'If this application running in the production environment',
    format: Boolean,
    default: isProduction
  },
  isDevelopment: {
    doc: 'If this application running in the development environment',
    format: Boolean,
    default: isDevelopment
  },
  isTest: {
    doc: 'If this application running in the test environment',
    format: Boolean,
    default: isTest
  },
  gas: {
    apiEndpoint: {
      doc: 'GAS API endpoint',
      format: String,
      default: '',
      env: 'GAS_API_URL'
    },
    authToken: {
      doc: 'GAS API auth token',
      format: String,
      default: '',
      env: 'GAS_API_AUTH_TOKEN'
    }
  },
  scoring: {
    serviceUrl: {
      doc: 'Grant Scoring API endpoint',
      format: String,
      default: '',
      env: 'SCORING_SERVICE_URL'
    },
    serviceAuth: {
      audience: {
        doc: 'JWT audience sent in the token request',
        format: String,
        default: 'grants-scoring-api',
        env: 'SCORING_SERVICE_AUTH_AUDIENCE'
      }
    }
  },
  apiInvocation: {
    localCdpServiceUrl: {
      doc: 'Base URL every apiInvocation cdpService resolves to when ENVIRONMENT is local, where there is no CDP host. The Docker stack sets the mockserver; set http://localhost:1080 when running outside Docker.',
      format: String,
      default: '',
      env: 'LOCAL_CDP_SERVICE_URL'
    }
  },
  consolidatedView: {
    authEnabled: {
      doc: 'Send an Entra bearer token with Consolidated View API requests. Set to false only when CV_API_ENDPOINT points at grants-platform-dal-stub, which ignores authentication. Refused in test and prod.',
      format: Boolean,
      default: true,
      env: 'CV_API_AUTH_ENABLED'
    },
    apiEndpoint: {
      doc: 'Consolidated View API endpoint',
      format: String,
      default: '',
      env: 'CV_API_ENDPOINT'
    },
    toleratedFailurePaths: {
      doc: 'Comma-separated list of GraphQL paths that are tolerated as partial failures from the DAL',
      format: Array,
      default: [],
      env: 'CV_API_TOLERATED_FAILURE_PATHS'
    },
    developerKey: {
      doc: 'Developer API key for the Consolidated View API',
      format: String,
      default: '',
      env: 'CV_API_DEVELOPER_KEY',
      sensitive: true
    }
  },
  feedback: {
    surveyUrl: {
      doc: 'Base Qualtrics survey URL for the feedback CTA (confirmation page + phase banner). Empty hides the CTA. e.g. https://defragroup.eu.qualtrics.com/jfe/form/SV_ba2ii3qywHVFytM',
      format: String,
      default: '',
      env: 'FEEDBACK_SURVEY_URL'
    }
  },
  entra: {
    tokenEndpoint: {
      doc: 'Microsoft entra token endpoint',
      format: String,
      default: '',
      env: 'ENTRA_INTERNAL_TOKEN_URL'
    },
    tenantId: {
      doc: 'Microsoft tenant ID',
      format: String,
      default: '',
      env: 'ENTRA_INTERNAL_TENANT_ID'
    },
    clientId: {
      doc: 'Microsoft client ID',
      format: String,
      default: '',
      env: 'ENTRA_INTERNAL_CLIENT_ID'
    },
    webIdentity: {
      audience: {
        doc: 'Audience (aud claim) requested on the STS Web Identity token. Must match the Audience configured on the Entra federated credential for this environment - confirmed via Graph API as "Grants Application UI" (the App Registration display name, not the service identifier) for every grants-ui environment (dev, test, ext-test, perf-test).',
        format: Array,
        default: ['Grants Application UI'],
        env: 'ENTRA_FEDERATED_CREDENTIALS_AUDIENCE'
      }
    }
  },
  log: {
    enabled: {
      doc: 'Is logging enabled',
      format: Boolean,
      default: process.env.NODE_ENV !== 'test',
      env: 'LOG_ENABLED'
    },
    level: {
      doc: 'Logging level',
      format: ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'],
      default: 'info',
      env: 'LOG_LEVEL'
    },
    format: {
      doc: 'Format to output logs in.',
      format: ['ecs', 'pino-pretty'],
      default: isProduction ? 'ecs' : 'pino-pretty',
      env: 'LOG_FORMAT'
    },
    redact: {
      doc: 'Log paths to redact',
      format: Array,
      default: isProduction ? ['req.headers.authorization', 'req.headers.cookie', 'res.headers'] : []
    }
  },
  httpProxy: /** @type {SchemaObj<string | null>} */ ({
    doc: 'HTTP Proxy',
    format: String,
    nullable: true,
    default: null,
    env: 'HTTP_PROXY'
  }),
  isSecureContextEnabled: {
    doc: 'Enable Secure Context',
    format: Boolean,
    default: isProduction,
    env: 'ENABLE_SECURE_CONTEXT'
  },
  isMetricsEnabled: {
    doc: 'Enable metrics reporting',
    format: Boolean,
    default: isProduction,
    env: 'ENABLE_METRICS'
  },
  sessionTimeout: {
    format: Number,
    default: fourHoursMs,
    env: 'SESSION_TIMEOUT'
  },
  session: sessionSchema,
  redis: redisSchema,
  nunjucks: {
    watch: {
      doc: 'Reload templates when they are changed.',
      format: Boolean,
      default: isDevelopment
    },
    noCache: {
      doc: 'Use a cache and recompile templates each time',
      format: Boolean,
      default: isDevelopment
    }
  },
  tracing: {
    header: {
      doc: 'Which header to track',
      format: String,
      default: 'x-cdp-request-id',
      env: 'TRACING_HEADER'
    }
  },
  googleAnalytics: {
    trackingId: {
      doc: 'Google Analytics tracking ID',
      format: String,
      // eslint-disable-next-line sonarjs/no-undefined-assignment -- Callers expect undefined for an unset tracking ID.
      default: undefined,
      env: 'GA_TRACKING_ID'
    }
  },
  cookieConsent: {
    cookiePolicyUrl: {
      doc: 'URL for the cookie policy page (single source of truth for footer and banner links)',
      format: String,
      default: '/cookies',
      env: 'COOKIE_POLICY_URL'
    },
    cookieName: {
      doc: 'Name of the cookie consent preference cookie',
      format: String,
      default: 'cookie_consent'
    },
    expiryDays: {
      doc: 'Number of days before cookie consent expires',
      format: Number,
      default: 365,
      env: 'COOKIE_CONSENT_EXPIRY_DAYS'
    }
  },
  shutter: {
    enabledSlugs: {
      doc: 'Comma-separated list of grant slugs that are shuttered. The optional shutter page content for a grant is read from SHUTTER_ENABLED_CONTENT_{SLUG}',
      format: Array,
      default: [],
      env: 'SHUTTER_ENABLED_SLUGS'
    }
  },
  notificationBanner: {
    excludedPathSuffixes: {
      doc: 'Comma-separated list of path suffixes on which the per-grant notification banner is never shown (e.g. the confirmation and print pages)',
      format: Array,
      default: ['/confirmation', '/print-submitted-application'],
      env: 'NOTIFICATION_BANNER_EXCLUDED_PATH_SUFFIXES'
    }
  },
  maps: {
    land: {
      apiKey: {
        doc: 'Ordnance Survey Maps API key used to render land parcel geometries.',
        format: String,
        default: '',
        env: 'LAND_MAPS_API_KEY',
        sensitive: true
      },
      baseUrl: {
        doc: 'Base URL of the OS Maps API raster ZXY tile service, proxied by /api/map/os-tiles. Configurable for the same reasons every other upstream is: pointing at a stub or sandbox, or routing through an egress proxy, without a code change. Note the layer and zoom range stay pinned in code — they are properties of the OS product, not deployment choices.',
        format: String,
        default: 'https://api.os.uk/maps/raster/v1/zxy',
        env: 'LAND_MAPS_BASE_URL'
      },
      tileCacheMaxAgeSeconds: {
        doc: 'Cache-Control max-age (seconds) served with map tiles and the basemap style. Exposed so a stale-tile problem can be investigated in a deployed environment by lowering the TTL, without cutting a release.',
        format: Number,
        default: 3600,
        env: 'MAP_TILE_CACHE_MAX_AGE_SECONDS'
      }
    },
    forms: {
      apiKey: {
        doc: 'Ordnance Survey Maps API key used by the Defra Forms location component.',
        format: String,
        default: '',
        env: 'FORMS_MAPS_API_KEY',
        sensitive: true
      },
      apiSecret: {
        doc: 'Ordnance Survey Maps API secret used by the Defra Forms location component.',
        format: String,
        default: '',
        env: 'FORMS_MAPS_API_SECRET',
        sensitive: true
      }
    }
  },
  devTools: devToolsSchema,
  applicationLock: {
    secret: {
      doc: 'Secret used to sign application lock tokens',
      format: String,
      default: 'default-lock-token-secret',
      env: 'APPLICATION_LOCK_TOKEN_SECRET',
      sensitive: true
    },
    releaseTimeoutMs: {
      doc: 'Timeout in ms for releasing application locks during sign-out (best-effort)',
      format: 'nat',
      default: 2000,
      env: 'APPLICATION_LOCK_RELEASE_TIMEOUT_MS'
    }
  },
  aws: {
    region: {
      doc: 'AWS region for SDK clients',
      format: String,
      default: 'eu-west-2',
      env: 'AWS_REGION'
    },
    endpointUrl: /** @type {SchemaObj<string | null>} */ ({
      doc: 'Custom AWS endpoint URL (e.g. Floci). Leave null to use real AWS.',
      format: String,
      nullable: true,
      default: null,
      env: 'AWS_ENDPOINT_URL'
    })
  },
  audit: {
    enabled: {
      doc: 'Publish audit events to the FCP Audit service SNS topic',
      format: Boolean,
      default: false,
      env: 'AUDIT_ENABLED'
    },
    snsTopicArn: {
      doc: 'ARN of the FCP Audit service SNS topic',
      format: String,
      default: '',
      env: 'AUDIT_SNS_TOPIC_ARN',
      sensitive: true
    },
    application: {
      doc: 'GIO application name identifying the source system in audit events (shared across the Grants services)',
      format: String,
      default: 'Grants',
      env: 'AUDIT_APPLICATION'
    }
  }
}

/** @type {SchemaObj<any>} */
export const config = convict({
  ...convictConfig,
  ...{
    defraId: defraId.getProperties(),
    landGrants: landGrants.getProperties(),
    agreements: agreements.getProperties(),
    externalLinks: externalLinks.getProperties(),
    sfdDocuments: sfdDocuments.getProperties()
  }
})

config.validate({ allowed: 'strict' })

validateBackendAuthConfig(config)
validateConsolidatedViewAuthConfig(config)

// ENVIRONMENT defaults to local, which uses mock tokens and accepts http API URLs.
if (isProduction && !process.env.ENVIRONMENT) {
  throw new Error(
    'ENVIRONMENT must be set when NODE_ENV=production. Use ENVIRONMENT=local to run a production build locally.'
  )
}

/**
 * @import { SchemaObj } from 'convict'
 */
