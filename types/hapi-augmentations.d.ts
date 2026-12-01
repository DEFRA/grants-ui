import '@hapi/hapi'
import type { CacheService } from '@defra/forms-engine-plugin/cache-service.js'
import type { FormModel } from '@defra/forms-engine-plugin/engine/models/index.js'

interface AuditEventInput {
  action: string
  entity?: string
  entityid?: string
  status?: string
  details?: Record<string, unknown>
}

declare module '@hapi/hapi' {
  interface ReqRefDefaults {
    Params: Record<string, string>
    Headers: Record<string, string | string[] | undefined>
    Query: Record<string, string | string[] | undefined>
  }

  interface ServerMethods {
    getFormService: () => object
  }

  interface Request {
    // Decorated by the audit-publisher plugin; no-ops when audit is disabled.
    // `sendAuditEvent` returns the publish Promise (await it); the
    // `...InBackground` variant is fire-and-forget and returns void.
    sendAuditEvent: (opts: AuditEventInput) => Promise<void>
    sendAuditEventInBackground: (opts: AuditEventInput) => void
  }

  interface ServerApplicationState {
    cache: {
      get: (key: string) => Promise<unknown>
      set: (key: string, value: unknown, ttl?: number) => Promise<void>
      drop: (key: string) => Promise<void>
    }
  }

  // Mirrors @defra/forms-engine-plugin's augmentation, which our tsc can't
  // resolve because the plugin's .d.ts uses path aliases (~/src/...).
  interface RequestApplicationState {
    accountBarNames?:
      import('../src/server/common/services/consolidated-view/account-bar-names.js').AccountBarNames | null
    cspNonce?: string
    /** Extra origins allowed in this response's CSP form-action (set by the sign-out handler). */
    cspFormAction?: string[]
    model?: FormModel
  }

  // Mirrors @defra/forms-engine-plugin's hapi augmentation; the plugin's own
  // declaration uses unresolvable ~/src/... path aliases so tsc can't see it.
  interface PluginProperties {
    'forms-engine-plugin': {
      cacheService: CacheService
    }
  }
}
