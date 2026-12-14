Feature: Phases

    Scenario: Start, continue, submit and view the claim phase of a submitted application
        Given there is no application data for SBI "800000018" and grant "example-grant-with-multi-applications"

        # login
        Given the user navigates to "/example-grant-with-multi-applications"
        And logs in as CRN "9000000022"

        # start, application
        Then the user should be at URL "start"
        When the user enters "North field" for "Application name"
        And continues

        # summary, application
        Then the user should be at URL "summary"
        And should have an application reference in the URL
        When the user continues

        # declaration, application
        Then the user should be at URL "declaration"
        When the user confirms and sends

        # confirmation, application
        Then the user should be at URL "confirmation"
        And should see heading "Application submitted"

        # GAS awaits a claim: the application's post-submission rule moves it on to the claim phase, started from the applications page
        Given the application status in GAS for reference number "{FIRST REFERENCE NUMBER}" is now "STATUS_AWAITING_CLAIM"
        And the user navigates to "/example-grant-with-multi-applications"
        Then the user should be at URL "applications"
        And should see the following applications
            | REFERENCE                | STATUS    | ACTION      |
            | {FIRST REFERENCE NUMBER} | Submitted | Start claim |
        When the user clicks "Start claim" for application "{FIRST REFERENCE NUMBER}"

        # start, claim: an application of its own, pre-populated from the application it continues
        Then the user should be at URL "start"
        And should see heading "Claim for your application"
        And should have an application reference in the URL
        And should not have application reference "{FIRST REFERENCE NUMBER}" in the URL
        And should see value "North field" for "Application name"
        When the user enters "250" for "Amount to claim"
        And continues

        # summary, claim
        Then the user should be at URL "summary"
        And should see the following answers
            | QUESTION         | ANSWER      |
            | Application name | North field |
            | Amount to claim  | 250         |

        # applications, a claim in progress is continued rather than started again
        Given the user navigates to "/example-grant-with-multi-applications/applications"
        Then the user should see the following applications
            | REFERENCE                | STATUS    | ACTION         |
            | {FIRST REFERENCE NUMBER} | Submitted | Continue claim |
        When the user clicks "Continue claim" for application "{FIRST REFERENCE NUMBER}"

        # summary, claim resumed
        Then the user should be at URL "summary"
        And should have application reference "{SECOND REFERENCE NUMBER}" in the URL
        When the user continues

        # declaration, claim
        Then the user should be at URL "declaration"
        When the user confirms and sends

        # confirmation, claim: submitted to GAS as part of the application it continues
        Then the user should be at URL "confirmation"
        And should see heading "Claim submitted"
        And should have application reference "{SECOND REFERENCE NUMBER}" in the URL
        And the phase application "{SECOND REFERENCE NUMBER}" should be submitted to GAS as part of application "{FIRST REFERENCE NUMBER}"
        And the grants-ui application statuses for SBI "800000018" and grant "example-grant-with-multi-applications" should be
            | REFERENCE                 | STATUS    |
            | {FIRST REFERENCE NUMBER}  | SUBMITTED |
            | {SECOND REFERENCE NUMBER} | SUBMITTED |

        # GAS no longer awaits a claim: the application leads to its submitted claim
        Given the application status in GAS for reference number "{FIRST REFERENCE NUMBER}" is now "RECEIVED"
        And the user navigates to "/example-grant-with-multi-applications/applications"
        Then the user should see the following applications
            | REFERENCE                | STATUS    | ACTION     |
            | {FIRST REFERENCE NUMBER} | Submitted | View claim |
        When the user clicks "View claim" for application "{FIRST REFERENCE NUMBER}"
        Then the user should be at URL "confirmation"
        And should see heading "Claim submitted"
        And should have application reference "{SECOND REFERENCE NUMBER}" in the URL

        # GAS withdraws the application: the withdrawal outranks its claim
        Given the application status in GAS for reference number "{FIRST REFERENCE NUMBER}" is now "APPLICATION_WITHDRAWN"
        And the user navigates to "/example-grant-with-multi-applications/applications"
        Then the user should see the following applications
            | REFERENCE                | STATUS    | ACTION |
            | {FIRST REFERENCE NUMBER} | Withdrawn |        |
