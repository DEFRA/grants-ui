Feature: Calling external APIs from a journey

    Scenario: A score from an external API is shown, recalculated when an answer changes, and submitted to GAS
        Given there is no application data for SBI "800000034" and grant "example-grant-with-api-invocation"

        # start
        Given the user navigates to "/example-grant-with-api-invocation"
        And logs in as CRN "9000000044"
        Then the user should see heading "Apply for Example Grant with API Invocation"
        When the user clicks on "Start now"

        # businesses-using-water
        Then the user should be at URL "businesses-using-water"
        And should see heading "How many businesses will use the water?"
        When the user selects "Only my business"
        And continues

        # score-results
        Then the user should be at URL "score-results"
        And should see heading "Score results"
        And should see "20 out of 100"
        When the user continues

        # summary
        Then the user should be at URL "summary"
        And should see the following answers
            | QUESTION                   | ANSWER           |
            | Businesses using the water | Only my business |
            | Total score                | 20               |
        When the user chooses to change their summary answer to question "Businesses using the water"

        # businesses-using-water, change the answer the score depends on
        Then the user should be at URL "businesses-using-water"
        When the user selects "5 or more businesses"
        And continues

        # score-results, recalculated
        Then the user should be at URL "score-results"
        And should see "80 out of 100"
        When the user continues

        # summary
        Then the user should be at URL "summary"
        And should see the following answers
            | QUESTION                   | ANSWER               |
            | Businesses using the water | 5 or more businesses |
            | Total score                | 80                   |
        When the user continues

        # declaration
        Then the user should be at URL "declaration"
        When the user confirms and sends

        # confirmation
        Then the user should be at URL "confirmation"
        And should see heading "Application submitted"
        And should see an "EGAI" reference number for their application
        And the GAS submission should contain the following answers
            | FIELD      | VALUE |
            | totalScore | 80    |
