# Multi-page repeaters

A standard repeater (`RepeatPageController`) asks the questions for each item on one page. A multi-page repeater spreads
each item's questions over several pages: a **repeat page** followed by one or more **item pages**. Answers from every
page are saved into the same list item when the last page is submitted, so they appear, are changed and are removed
together.

## Configuration

1. Add the repeat page as usual, with `controller: RepeatPageController` and a `repeat` block. It owns the list name,
   item title, minimum and maximum items, the list of added items and removing an item.
2. Give the repeat page `config.list`, which shows the list of added items as a table (see
   [Repeater List as a Table](./FEATURES.md#repeater-list-as-a-table)).
3. Directly after it, add each item page with `controller: RepeatItemPageController` and `config.repeatPage` set to the
   repeat page's path. Item pages have no `repeat` block.

Item page titles and questions can name the item from its own answers with `{{ }}`, for example
`title: Water use by {{ businessName }}`. Answers are escaped. An item page with no title is headed with its question
when it asks only one, and otherwise with the item title from `repeat.options.title`, for example "Business".

The caption above the repeat page and each item page is the section title. Without a section, or when the section
has `hideTitle: true`, it is the item title from `repeat.options.title` and the item's number, for example
"Business 1".

The button on the repeat page and on each item page before the last reads "Continue", because nothing is saved yet.
The last item page reads "Save and continue". Set `config.submitButtonText` on a page to relabel that page's button;
the grant's `metadata.options.submitButtonText` does not apply to these pages.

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
    config:
      list:
        columns:
          - title: Business name
            component: businessName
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

- A repeat page with item pages must have `config.list`.
- An item page must have `config.repeatPage`, and only item pages can have it.
- `config.repeatPage` must be the path of a `RepeatPageController` page.
- Item pages must directly follow their repeat page, with no other pages in between apart from item pages for the same
  repeater.
- Item pages cannot have a `condition`. They are shown whenever their repeat page is shown, so put the condition on the
  repeat page.
- An item page must have at least one question.
- An item page must have the same `section` as its repeat page.
- Component names must be unique across the repeat page and its item pages, because they share one list item.

### Limits

- File uploads are not supported on item pages, and the form does not stop you adding one. The engine only accepts a
  file upload on its own upload page controller, which an item page cannot use.
- Payment components are not supported on item pages either: the engine skips payment pages when moving through the
  journey.
- Conditions elsewhere in the form cannot use an item's answers. This is also true of a standard repeater.
- The grant's GAS schema must list the answers from every item page, as each item is submitted as one object.
- A user's answers for an item are saved to their application when they submit its last page. Until then they are held
  for their current sign-in only, for one item at a time, so they are lost if the user signs out, their session ends,
  they start another item, they return to the list or an item is removed.
- Changing the questions of a repeater that is already live can leave saved items that no longer fit it, for example
  when an item page is added or a question is removed. The user cannot continue past the list until they change or
  remove each of those items. Changing an item and submitting all its pages drops answers to questions that are no
  longer asked.

## Journey behaviour

- Adding an item, or changing one from the list, goes through the repeat page and every item page in order. The last
  page saves the item and returns to the list.
- When an item is being added, the last page also has a "Save and add another" button, named after the item title, for
  example "Save and add another business". It saves the item and opens the first page of a new one, without returning
  to the list. It is not shown when saving the item fills the list, or when an item is being changed.
- Nothing is saved before the last page. If the user leaves part-way, the list is as it was: a new item is not added
  and a changed item keeps its saved answers.
- Back on an item page goes to the item's previous page and shows the answers already given. Back on the first page
  returns to the list.
- The minimum number of items is checked when the user continues from the list, so an item can be saved while the list
  is still too short.
- At the maximum number of items the list shows a message in place of the add button, and a new item cannot be opened.
- Item pages are skipped when moving on from the list. Check answers and later pages send the user to the list while
  the number of items is outside its limits or a saved item no longer fits the form.
- An item page opened for an item that does not exist, such as one that was removed, sends the user to the list.
- Check answers and print pages show each item's answers from every page in one card.
- In a task list, the repeater's task is "Not started" until an item is saved, "In progress" while the number of items
  is outside its limits or a saved item no longer fits the form, and "Completed" otherwise. Item pages do not appear as
  tasks of their own.

## Example

The
[Example grant with multi-page repeater](../compose/config-broker/example-grants/example-grant-with-multi-page-repeater/grants-ui/example-grant-with-multi-page-repeater.yaml)
asks about each business the applicant is sharing water with. An earlier question, "How many businesses will you
share water with?", sets the limits with `config.list.rangeFromState`: "1" needs exactly one business and "2 to 3"
needs two or three. With "None", a `condition` on the repeat page leaves the businesses pages out.
