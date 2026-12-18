Feature: Task Lists Showing Questions

    Scenario: Complete a task list based grant application showing all questions
        Given there is no application data for SBI "800000012" and grant "example-grant-with-task-list"

        # start
        Given the user navigates to "example-grant-with-task-list"
        And logs in as CRN "9000000014"
        Then the user should be at URL "start"
        Then the user should see heading "Apply for Example Grant with Task List"
        And the page is analyzed for accessibility
        When the user clicks on "Start now"

        # eligibility-check
        Then the user should be at URL "eligibility-check"
        And should see heading "Example Eligibility Check"
        And the page is analyzed for accessibility
        When the user selects "No"
        And continues

        # terminal-page
        Then the user should be at URL "terminal-page"
        And should see heading "Terminal Page Example"
        And the page is analyzed for accessibility
        When the user navigates backward

        # eligibility-check
        Then the user should be at URL "eligibility-check"
        When the user selects "Yes"
        And continues

        # tasks
        Then the user should be at URL "tasks"
        And should see heading "Example Task List"
        And the page is analyzed for accessibility
        And the task list completion summary should be hidden
        And should see the following task list with questions
            | Example task one              |                  |
            | Example multiple components   | Not started      |
            | Optional choice               | Cannot start yet |
            | Single component              | Cannot start yet |
            | Example task two              |                  |
            | Compound component            | Cannot start yet |
            | Land parcels                  | Cannot start yet |
            | Example with guidance         | Cannot start yet |
            | Project delivery              |                  |
            | Project start year            | Cannot start yet |
            | Project duration in months    | Cannot start yet |
            | Project location              | Cannot start yet |
            | Example check and submit task |                  |
            | Check your answers            | Cannot start yet |
            | Confirm and send              | Cannot start yet |
        When the user selects task "Example multiple components"

        # multiple-components-task-page
        Then the user should be at URL "multiple-components-task-page"
        And should see task title "Example task one"
        And should see heading "Example multiple components"
        And the page is analyzed for accessibility
        When the user enters the following
            | FIELD                  | VALUE       |
            | First name             | James       |
            | Middle name (optional) | Joseph      |
            | Last name              | Test-Farmer |
        And continues

        # optional-choice-task-page
        Then the user should be at URL "optional-choice-task-page"
        And should see task title "Example task one"
        And should see heading "Example optional choice"
        And the page is analyzed for accessibility
        When the user selects "No"
        And continues

        # single-component-task-page
        Then the user should be at URL "single-component-task-page"
        And should see task title "Example task one"
        And should see label heading "Example single component"
        And the page is analyzed for accessibility
        When the user enters "cl-defra-gae-test-applicant-email@equalexperts.com" for label heading "Example single component"
        And continues

        # tasks
        Then the user should be back at URL "tasks"
        And the page is analyzed for accessibility
        And should see the following task list with questions
          | Example task one              |                  |
          | Example multiple components   | Completed        |
          | Optional choice               | Completed        |
          | Single component              | Completed        |
          | Example task two              |                  |
          | Compound component            | Not started      |
          | Land parcels                  | Cannot start yet |
          | Example with guidance         | Cannot start yet |
          | Project delivery              |                  |
          | Project start year            | Not started      |
          | Project duration in months    | Not started      |
          | Project location              | Cannot start yet |
          | Example check and submit task |                  |
          | Check your answers            | Cannot start yet |
          | Confirm and send              | Cannot start yet |
        And should see the following task headings in the same any-order group
          | Example task two |
          | Project delivery |
        And should see "You can answer the available questions in any order" below the "Project delivery" task list heading
        When the user selects task "Compound component"

        # compound-component-task-page
        Then the user should be at URL "compound-component-task-page"
        And should see task title "Example task two"
        And should see heading "Example compound component"
        And the page is analyzed for accessibility
        When the user enters the following
            | FIELD                     | VALUE            |
            | Address line 1            | Test Farm        |
            | Address line 2 (optional) | Cogenhoe         |
            | Town                      | Northampton      |
            | County (optional)         | Northamptonshire |
            | Postcode                  | NN7 1NN          |
        And continues

        # select-land-parcel
        Then the user should be at URL "select-land-parcel"
        And the page is analyzed for accessibility
        When the user selects the following
            | SD6351 8781 |
        And continues

        # example-task-with-guidance
        Then the user should be at URL "example-task-with-guidance"
        And should see task title "Example task two"
        And should see heading "Example with guidance"
        And the page is analyzed for accessibility
        When the user enters "150000.50" for "Example number field"
        And the user enters "150000.50" for "Capacity without number formatting (optional)"
        And continues

        # tasks
        Then the user should be back at URL "tasks"
        And the page is analyzed for accessibility
        And should see the following task list with questions
          | Example task one              |                  |
          | Example multiple components   | Completed        |
          | Optional choice               | Completed        |
          | Single component              | Completed        |
          | Example task two              |                  |
          | Compound component            | Completed        |
          | Land parcels                  | Completed        |
          | Example with guidance         | Completed        |
          | Project delivery              |                  |
          | Project start year            | Not started      |
          | Project duration in months    | Not started      |
          | Project location              | Cannot start yet |
          | Example check and submit task |                  |
          | Check your answers            | Cannot start yet|
          | Confirm and send              | Cannot start yet |

        # revisit a task
        When the user selects task "Example with guidance"

        # example-task-with-guidance
        Then the user should be at URL "example-task-with-guidance"
        When the user enters "200000.50" for "Example number field"
        And the user enters "200000.50" for "Capacity without number formatting (optional)"
        And continues

        # tasks
        Then the user should be back at URL "tasks"
        And the page is analyzed for accessibility
        And should see the following task list with questions
        | Example task one              |                  |
        | Example multiple components   | Completed        |
        | Optional choice               | Completed        |
        | Single component              | Completed        |
        | Example task two              |                  |
        | Compound component            | Completed        |
        | Land parcels                  | Completed        |
        | Example with guidance         | Completed        |
        | Project delivery              |                  |
        | Project start year            | Not started      |
        | Project duration in months    | Not started      |
        | Project location              | Cannot start yet |
        | Example check and submit task |                  |
        | Check your answers            | Cannot start yet|
        | Confirm and send              | Cannot start yet |
        And should see "You can answer the available questions in any order" below the "Project delivery" task list heading
        When the user selects task "Project duration in months"

        Then the user should be at URL "project-duration"
        When the user enters "1" for "Project duration in months"
        And continues
        Then the user should be at URL "project-duration-too-short"
        And should see heading "Your project must last at least two months"
        When the user navigates to "/example-grant-with-task-list/declaration"
        Then the user should be back at URL "tasks"
        When the user selects task "Project duration in months"
        Then the user should be at URL "project-duration"
        When the user enters "12" for "Project duration in months"
        And continues
        Then the user should be back at URL "tasks"
        And should not see "You can answer the available questions in any order" below the "Project delivery" task list heading
        When the user navigates to "/example-grant-with-task-list/project-location"
        Then the user should be back at URL "tasks"
        When the user selects task "Project start year"

        Then the user should be at URL "project-start-year"
        When the user enters "2027" for "Project start year"
        And continues
        Then the user should be at URL "project-location"
        And the page is analyzed for accessibility
        When the user enters "Northamptonshire" for "Project location"
        And continues
        Then the user should be back at URL "tasks"
        And the task list should have no any-order task group
        And should not see "You can answer the available questions in any order" below the "Project delivery" task list heading
        When the user selects task "Check your answers"

        # summary
        Then the user should be at URL "summary"
        And should see heading "Check your answers"
        And the user should see answer "200,000.50m³" for question "Number with guidance"
        And the user should see answer "200000.50m³" for question "Capacity without number formatting (optional)"
        And the user should see answer "Northamptonshire" for question "Project location"
        And the page is analyzed for accessibility
        When the user continues

        # declaration
        Then the user should be at URL "declaration"
        And should see heading "Confirm and send"
        And the page is analyzed for accessibility
        When the user confirms and sends

        # confirmation
        Then the user should be at URL "confirmation"
        And should see heading "Details submitted"
        And the page is analyzed for accessibility
        And should see an "EGWT" reference number for their application
        When the user clicks on "View / Print submitted application (opens in new tab)"
        Then a new tab should be opened at URL "print-submitted-application" and closed by the user

        # print-submitted-application
        Given the user navigates to "/example-grant-with-task-list/print-submitted-application"
        Then the user should see heading "Example grant with task list application"
        And the page is analyzed for accessibility
        Then the user should see the following submitted application details
            | Application number                 | {REFERENCE NUMBER} |
            | Submitted answers                  |                    |
            | Number with guidance               | 200,000.50m³       |
            | Capacity without number formatting | 200000.50m³        |
        And should see button "Print this page"
