import { enableRepeatTaskContext } from '~/src/server/task-list/repeat-task-context.js'
import { enableMultiPageRepeat } from './multi-page-repeat.js'
import { enableEmptyRepeatList } from './repeat-page-empty-list.js'
import { enableRepeatPageItemNames } from './repeat-page-item-names.js'
import { enableRepeatListTable } from './repeat-page-list-table.js'
import { enableRepeatNumberFormatting } from './repeat-page-number-formatting.js'

/**
 * Adds grants-ui behaviour to the resolved repeat page. Each addition wraps the
 * ones before it, so their order matters.
 * @param {import('@defra/forms-engine-plugin/types').AnyFormRequest} request
 */
export function enableRepeatPage(request) {
  enableEmptyRepeatList(request)
  enableRepeatPageItemNames(request)
  enableRepeatNumberFormatting(request)
  enableRepeatTaskContext(request)
  enableMultiPageRepeat(request)
  enableRepeatListTable(request)
}
