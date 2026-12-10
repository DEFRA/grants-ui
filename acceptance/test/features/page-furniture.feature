Feature: Page Furniture

    Scenario: Header and footer show expected branding, account details and links
        Given there is no application data for SBI "800000005" and grant "example-grant-with-auth"

        # start
        Given the user navigates to "/example-grant-with-auth"
        And logs in as CRN "9000000019"
        Then the user should see heading "Example Grant"

        # header
        And the user should see full GOV.UK branding as a public beta service
        And the user should see a phase banner feedback link with journey "application-inprogress"

        # account bar names come from DAL, not Defra ID
        And the user should see the following account bar details
            | ORGANISATION | Test Birchwood Farm |
            | SBI          | 800000005           |
            | NAME         | Teddy Test-Quill    |
        And the user should not see organisation "Test Montgomery Hall Estate" in the account bar
        And the user should not see user "Peregrine Test-Fotheringham" in the account bar

        # footer links
        And the footer should contain the following links
            | TEXT                       | URL                                                                                                  |
            | Privacy (opens in new tab) | https://www.gov.uk/government/organisations/rural-payments-agency/about/personal-information-charter |
            | Cookies                    |                                                                                                      |
            | Clear application state    |                                                                                                      |
