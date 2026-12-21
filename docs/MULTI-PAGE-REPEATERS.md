# Multi-page repeaters

A standard repeater (`RepeatPageController`) asks the questions for each item on one page. A multi-page repeater spreads
each item's questions over several pages: a **repeat page** followed by one or more **item pages**. Answers from every
page are saved into the same list item, so they appear, are changed and are removed together.

## Configuration

1. Add the repeat page as usual, with `controller: RepeatPageController` and a `repeat` block. It owns the list name,
   item title, minimum and maximum items, the list of added items and removing an item.
2. Directly after it, add each item page with `controller: RepeatItemPageController` and `config.repeatPage` set to the
   repeat page's path. Item pages have no `repeat` block.

Item page titles and questions can name the item from its own answers with `{{ }}`, for example
`title: Water use by {{ businessName }}`. Answers are escaped.

The caption above an item page is its section title. Without a section, it is the item title from
`repeat.options.title` and the item's number, for example "Business 1". The repeat page keeps the engine's caption
("Your project: Business 1" in a task list); set `hideTitle: true` on the section to leave the section title out.

The button on the repeat page and on each item page reads "Continue", or the grant's
`metadata.options.submitButtonText`. Set `config.submitButtonText` on a page to relabel that page's button.

```yaml
pages:
  - title: Business details
    path: /other-businesses
    controller: RepeatPageController
    repeat:
      options:
        name: otherBusinesses
        title: Business
      schema:
        min: 1
        max: 4
    components:
      - name: businessName
        type: TextField
        # ...

  - title: Water use by {{ businessName }}
    path: /business-crops
    controller: RepeatItemPageController
    config:
      repeatPage: /other-businesses
    components:
      - name: cropsIrrigated
        type: CheckboxesField
        # ...

  - title: Land {{ businessName }} will irrigate
    path: /business-irrigated-land
    controller: RepeatItemPageController
    config:
      repeatPage: /other-businesses
    components:
      - name: irrigatedArea
        type: NumberField
        # ...
```

### Rules

A page is an item page when it uses `RepeatItemPageController`. The form fails to load with a configuration error if
any of these rules is broken:

- An item page must have `config.repeatPage`, and only item pages can have it.
- `config.repeatPage` must be the path of a `RepeatPageController` page.
- Item pages must directly follow their repeat page, with no other pages in between apart from item pages for the same
  repeater.
- Item pages cannot have a `condition`. They are shown whenever their repeat page is shown, so put the condition on the
  repeat page.
- An item page must have at least one question.
- An item page must have the same `section` as its repeat page.
- Component names must be unique across the repeat page and its item pages, because they share one list item.
- An item page cannot have a `FileUploadField` or `PaymentField` component.

### Limits

- File uploads are not supported on item pages. The engine only accepts a file upload on its own upload page
  controller, which an item page cannot use.
- Payment components are not supported on item pages: the engine skips payment pages when moving through the journey.
- Conditions elsewhere in the form cannot use an item's answers. This is also true of a standard repeater.
- The grant's GAS schema must list the answers from every item page, as each item is submitted as one object.
- Adding item pages to a repeater that is already live makes saved items **Incomplete** until the user answers the new
  pages.
- Removing a question from a repeater that is already live makes saved items that answered it **Incomplete** until the
  user saves the item's first page again, which drops the old answer.

## Journey behaviour

- After the user saves any page of an item, they go to that item's first unfinished page. If every page is finished,
  they go to the list of added items.
- A page is finished for an item when every question on it has been saved and the answers are still valid. A page with
  only optional questions is finished once the user has continued past it.
- Saving an earlier page of an item again keeps the answers from its other pages.
- Back on an item page goes to the item's previous page. When the user came from the list to change an answer, Back
  and Continue return to the list.
- The list shows a card per item with all its answers. Each answer has a Change link to the page that asks it.
- Items with an unfinished page are tagged **Incomplete** and have a Continue link. The user cannot continue past the
  list until every item is complete or removed.
- The minimum number of items is checked when the user continues from the list, so an item can be finished while the
  list is still too short.
- Item pages are skipped when moving on from the list. Check answers and later pages send the user to the list while an
  item is incomplete or the list is too short.
- An item page opened for an item that does not exist, such as one that was removed, sends the user to the list.
- Check answers and print pages show each item's answers from every page in one card.
- In a task list, the repeater's task is complete only when every item is complete. Item pages do not appear as tasks of
  their own.

### List as a table

A repeat page with `config.list` shows its list as a table (see
[Repeater List as a Table](./FEATURES.md#repeater-list-as-a-table)). The table has one Change link per item, not one
per answer, so three things differ from the card list:

- Change opens the item's first page. Each Continue goes to the next page in order, and the last page returns to the
  list.
- Back on an item page goes to the item's previous page. Back on the first page returns to the list.
- An item with an unfinished page shows the **Incomplete** tag in its row.

## Examples

Both examples ask about each business the applicant is sharing water with, and show the list as a table. Remove
`config.list` from the repeat page to see the card list.

- [Example grant with multi-page repeater](../compose/config-broker/example-grants/example-grant-with-multi-page-repeater/grants-ui/example-grant-with-multi-page-repeater.yaml)
- [Example grant with multi-page repeater in a task list](../compose/config-broker/example-grants/example-grant-with-multi-page-repeater-task-list/grants-ui/example-grant-with-multi-page-repeater-task-list.yaml)
