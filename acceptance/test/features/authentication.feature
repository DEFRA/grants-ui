Feature: Authentication

    Scenario: Sign out of Defra ID, sign in as another user and handle a Defra ID error
        Given there is no application data for SBI "800000023" and grant "example-grant-with-auth"
        And there is no application data for SBI "800000019" and grant "example-grant-with-auth"

        # login as user 1
        Given the user navigates to "/example-grant-with-auth"
        And logs in as CRN "9000000032"
        Then the user should see SBI "800000023" as the logged in organisation

        # start
        Then the user should be at URL "start"
        And should see heading "Example Grant"
        When the user clicks on "Start now"

        # check-details
        Then the user should be at URL "check-details"
        When the user selects "Yes"
        And continues

        # yes-no-field
        Then the user should be at URL "yes-no-field"
        When the user selects "Yes"
        And continues

        # autocomplete-field
        Then the user should be at URL "autocomplete-field"
        When the user selects "England" for AutocompleteField "Country"
        And continues

        # radios-field
        Then the user should be at URL "radios-field"

        # sign-out and sign in as user 2
        Given the user signs out of Defra ID
        And navigates to "/example-grant-with-auth"
        And logs in as CRN "9000000023"
        Then the user should see SBI "800000019" as the logged in organisation

        # start
        Then the user should be at URL "start"
        And should see heading "Example Grant"
        When the user clicks on "Start now"

        # check-details
        Then the user should be at URL "check-details"
        When the user selects "Yes"
        And continues

        # yes-no-field
        Then the user should be at URL "yes-no-field"
        When the user selects "Yes"
        And continues

        # autocomplete-field
        Then the user should be at URL "autocomplete-field"
        When the user selects "Wales" for AutocompleteField "Country"
        And continues

        # radios-field
        Then the user should be at URL "radios-field"

        # sign-out and sign in again as user 1
        Given the user signs out of Defra ID
        And navigates to "/example-grant-with-auth"
        And logs in as CRN "9000000032"
        Then the user should see SBI "800000023" as the logged in organisation

        # radios-field, first unanswered question
        Then the user should be at URL "radios-field"
        When the user navigates backward
        Then the user should be at URL "autocomplete-field"
        When the user navigates backward

        # yes-no-field, check previously entered answer
        Then the user should be at URL "yes-no-field"
        And should see "Yes" as the selected radio option
        When the user continues

        # autocomplete-field, check previously entered answer
        Then the user should be at URL "autocomplete-field"
        And should see "England" selected for AutocompleteField "Country"

        # simulate Defra ID returning an error to the sign-in callback
        Given the user signs out of Defra ID
        And navigates to "/auth/sign-in-oidc?error=server_error&error_description=AADB2C%3a+Sorry%2c+an+error+occurred!%0d%0aCorrelation+ID%3a+0b5c6f1e-2d3a-4b8c-9e7f-1a2b3c4d5e6f"
        Then the user should be at URL "auth/sign-in-oidc"
        And should see heading "Service unavailable"
        And should see "You cannot access this service at the moment because of a technical problem."

    Scenario: Sign in with an organisation that has no SBI, e.g. a firm of agents
        Given the user navigates to "/example-grant-with-auth"
        And logs in as CRN "9000000045"
        And selects organisation "Test Willow Beck Agency"
        And continues
        Then the user should see heading "You cannot use this service for this organisation"
        And should see "The organisation you selected does not have a Single Business Identifier (SBI)."
