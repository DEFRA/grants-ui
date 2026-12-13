import { buildDemoData, buildDemoPayment, buildDemoPrintAnswers } from '../helpers/index.js'
import {
  buildPrintViewModel,
  enrichDefinitionWithListItems,
  processConfigurablePrintContent
} from '../../common/helpers/print-application-service/print-application-service.js'
import { generateFormNotFoundResponse, resolveFormDefinition } from '../utils/index.js'
import { debug, LogCodes } from '../../common/helpers/logging/log.js'

/**
 * Main demo print application handler
 * @param {object} request - Hapi request object
 * @param {object} h - Hapi response toolkit
 * @returns {Promise<object>} Hapi response
 */
export async function demoPrintApplicationHandler(request, h) {
  try {
    const { slug } = request.params

    const definition = await resolveFormDefinition(request)

    if (!definition) {
      return generateFormNotFoundResponse(slug, h)
    }

    const form = { id: slug, slug, title: definition.name ?? slug, name: definition.name ?? slug }

    enrichDefinitionWithListItems(definition)

    const answers = buildDemoPrintAnswers(definition)
    const savedState = { ...answers }
    if (slug === 'farm-payments') {
      savedState.payment = buildDemoPayment()
    }
    const demoData = buildDemoData()

    const configurablePrintContent = processConfigurablePrintContent(
      /** @type {Record<string, any>} */ (definition.metadata)?.printPage?.configurablePrintContent,
      slug
    )

    const viewModel = buildPrintViewModel({
      definition,
      form,
      answers,
      savedState,
      referenceNumber: demoData.referenceNumber,
      submittedAt: new Date().toISOString(),
      slug,
      sessionData: {
        businessName: demoData.businessName,
        sbi: demoData.sbi,
        contactName: demoData.contactName
      },
      configurablePrintContent
    })

    return h.view('print-submitted-application', viewModel)
  } catch (error) {
    debug(LogCodes.PRINT_APPLICATION.ERROR, {
      userId: 'demo',
      errorMessage: `Demo print application route error: ${/** @type {Error} */ (error).message}`,
      slug: request.params?.slug
    })

    return h.view('dev-tools/error', {
      pageTitle: 'Demo Print Application Error',
      errorHeading: 'Development Mode Error',
      errorDetail: /** @type {Error} */ (error).message,
      backLink: '/dev',
      backLinkText: 'Back to Dev Tools',
      hideAccountBar: true,
      hidePhaseBanner: true
    })
  }
}
