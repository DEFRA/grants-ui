Feature: API Invocation
    Follow the example-grant-with-api-invocation journey:
    - Showing a score returned by an API configured in the form definition
    - Recalculating the score on the score results page after its input changes on Check your answers
    - Showing the score on Check your answers and on the print submitted application page

    Scenario: Score from a configured API is shown, recalculated after a changed answer and submitted
        Given there is no application data for SBI "800000019" and grant "example-grant-with-api-invocation"

        # start
        Given the user navigates to "/example-grant-with-api-invocation"
        And logs in as CRN "9000000023"
        Then the user should be at URL "start"
        And should see heading "Apply for Example Grant with API Invocation"
        And the page is analyzed for accessibility
        When the user clicks on "Start now"

        # businesses-using-water
        Then the user should be at URL "businesses-using-water"
        And should see heading "How many businesses will use the water?"
        And the page is analyzed for accessibility
        When the user selects "Only my business"
        And continues

        # score-results: the score comes from the API
        Then the user should be at URL "score-results"
        And should see heading "Score results"
        And should see "20 out of 100"
        And the page is analyzed for accessibility
        When the user continues

        # summary
        Then the user should be at URL "summary"
        And should see heading "Check your answers"
        And should see the following answers
            | QUESTION                   | ANSWER           |
            | Businesses using the water | Only my business |
            | Total score                | 20               |
        And the page is analyzed for accessibility

        # RULE: changing the answer sent to the API returns the user to the score results page for a new score
        When the user chooses to change their summary answer to question "Businesses using the water"
        Then the user should be at URL "businesses-using-water"
        And should see "Only my business" as the selected radio option
        When the user selects "5 or more businesses"
        And continues
        Then the user should be at URL "score-results"
        And should see "80 out of 100"
        When the user continues

        # summary
        Then the user should be back at URL "summary"
        And should see the following answers
            | QUESTION                   | ANSWER               |
            | Businesses using the water | 5 or more businesses |
            | Total score                | 80                   |
        When the user continues

        # declaration
        Then the user should be at URL "declaration"
        And should see heading "Confirm and send"
        And the page is analyzed for accessibility
        When the user confirms and sends

        # confirmation
        Then the user should be at URL "confirmation"
        And should see heading "Application submitted"
        And the page is analyzed for accessibility
        And should see an "EGAI" reference number for their application
        When the user clicks on "View / Print submitted application (opens in new tab)"
        Then a new tab should be opened at URL "print-submitted-application" and closed by the user

        # print-submitted-application
        Given the user navigates to "/example-grant-with-api-invocation/print-submitted-application"
        Then the user should see heading "Example grant with API invocation application"
        And the page is analyzed for accessibility
        And should see the following submitted application details
            | Application number         | {REFERENCE NUMBER}   |
            | Submitted answers          |                      |
            | Businesses using the water | 5 or more businesses |
            | Total score                | 80                   |

        # validate GAS submission
        And the reference number along with SBI "800000019" and CRN "9000000023" should be submitted to GAS

        # validate Mongo state storage: the score is saved as an additional answer
        And the following application state should be stored for CRN "9000000023" and SBI "800000019" and grant "example-grant-with-api-invocation"
            | FIELD                        | VALUE              |
            | $$__referenceNumber          | {REFERENCE NUMBER} |
            | applicationStatus            | SUBMITTED          |
            | submittedBy                  | 9000000023         |
            | businessesUsingWater         | FIVE_OR_MORE       |
            | additionalAnswers.totalScore | 80                 |
