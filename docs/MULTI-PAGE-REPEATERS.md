# Multi-page repeaters

A standard repeater (`RepeatPageController`) asks the questions for each item on one page. A multi-page repeater spreads
each item's questions over several pages: a **repeat page** followed by one or more **item pages**. Answers from every
page are saved into the same list item, so they appear, are changed and are removed together.

## Configuration

1. Add the repeat page as usual, with `controller: RepeatPageController` and a `repeat` block. It owns the list name,
   item title, minimum and maximum items, the list of added items and removing an item.
2. Directly after it, add each item page with `controller: RepeatItemPageController` and `config.repeatPage` set to the
   repeat page's path. Item pages have no `repeat` block.

```yaml
pages:
  - title: Vehicle details
    path: /vehicles
    controller: RepeatPageController
    repeat:
      options:
        name: vehicles
        title: Vehicle
      schema:
        min: 1
        max: 5
    components:
      - name: vehicleType
        type: RadiosField
        # ...

  - title: How will the vehicle be used?
    path: /vehicle-use
    controller: RepeatItemPageController
    config:
      repeatPage: /vehicles
    components:
      - name: vehicleUses
        type: CheckboxesField
        # ...

  - title: How much will the vehicle cost?
    path: /vehicle-cost
    controller: RepeatItemPageController
    config:
      repeatPage: /vehicles
    components:
      - name: vehicleCost
        type: NumberField
        # ...
```

### Rules

- `config.repeatPage` must be the path of a `RepeatPageController` page.
- Item pages must follow their repeat page, with no other pages in between apart from item pages for the same repeater.
- Component names must be unique across the repeat page and its item pages, because they share one list item.
- Item pages have no conditions of their own. They are shown whenever their repeat page is shown.

The form fails to load with a configuration error if the first two rules are broken.

## Journey behaviour

- After the user saves any page of an item, they go to that item's first unanswered page. If every page is answered,
  they go to the list of added items.
- The list shows a card per item with all its answers. Each answer has a Change link to the page that asks it.
- Items with unanswered required questions are tagged **Incomplete** and have a Continue link. The user cannot continue
  past the list until every item is complete or removed.
- Item pages are skipped when moving on from the list, and a user cannot reach later pages while an item is incomplete.
- Check answers and print pages show each item's answers from every page in one card.
- In a task list, the repeater's task is complete only when every item is complete. Item pages do not appear as tasks of
  their own.
- Saving and returning part-way through an item brings the user back to the list, not to the page they left.

## Examples

- [Example grant with multi-page repeater](../compose/config-broker/example-grants/example-grant-with-multi-page-repeater/grants-ui/example-grant-with-multi-page-repeater.yaml)
- [Example grant with multi-page repeater in a task list](../compose/config-broker/example-grants/example-grant-with-multi-page-repeater-task-list/grants-ui/example-grant-with-multi-page-repeater-task-list.yaml)
