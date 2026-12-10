Feature: Reusable Components
    Follow the example-grant-with-auth journey:
    - Exercising all reusable UI components
    - Checking GOV.UK phase is observed
    - Checking the non-production environment banner is shown
    - Checking notification banners are shown and hidden
    - Changing answers from the summary, including invalidating linked answers when land parcels change
    - Checking the print submitted application page, including hidden fields being excluded
    - Validating the GAS submission against its schema
    - Checking the x-cdp-request-id header is forwarded to other CDP services

    Scenario: Use all available components in example journey and analyze accessibility
        Given there is no application data for SBI "800000013" and grant "example-grant-with-auth"

        # start
        Given the user navigates to "/example-grant-with-auth"
        And logs in as CRN "9000000017"
        Then the user should see heading "Example Grant"
        And the page is analyzed for accessibility
        And the user should see a notification banner
        And should see full GOV.UK branding as a public beta service
        And should see the non-production environment banner
        When the user clicks on "Start now"

        # check-details
        Then the user should be at URL "check-details"
        And should see heading "Check your details"
        And the page is analyzed for accessibility
        And the user should see a notification banner
        And the user should be able to check the following details
            | QUESTION                                | ANSWER                         |
            | Applicant name                          | Dr Elsie T Test-Oakhurst       |
            | Organisation name                       | Test Kestrel Moor Farm         |
            | Single Business Identifier (SBI) number | 800000013                      |
            | Business reference                      | 7000000013                     |
            | Organisation email                      | contact+800000013@example.test |
            | Mobile phone number                     | 07700900513                    |
            | Landline phone number                   | 01632960513                    |
            | Organisation address                    | Test Kestrel Moor Farm House   |
            |                                         | Test Park                      |
            |                                         | Mockford                       |
            |                                         | ZZ13 2ZZ                       |
            | VAT registration number                 | GB800000013                    |
            | Legal Status                            | Private Ltd Company            |
            | Company Registration Number             | Not entered                    |
            | CPH number                              | 99/902/0013                    |
        When the user selects "No"
        And continues

        # update-details
        Then the user should be at URL "update-details"
        And should see heading "Contact the RPA to update your details"
        And the page is analyzed for accessibility
        When the user navigates backward

        # check-details
        Then the user should be at URL "check-details"
        When the user selects "Yes"
        And continues

        # yes-no-field
        Then the user should be at URL "yes-no-field"
        And should see heading "YesNoField Example"
        And the page is analyzed for accessibility
        When the user selects "No"
        And continues

        # terminal-page
        Then the user should be at URL "terminal-page"
        And should see heading "Terminal Page Example"
        And the page is analyzed for accessibility
        When the user navigates backward

        # yes-no-field
        Then the user should be at URL "yes-no-field"
        When the user selects "Yes"
        And continues

        # autocomplete-field
        Then the user should be at URL "autocomplete-field"
        And should see heading "AutocompleteField Example"
        And the page is analyzed for accessibility
        When the user selects "England" for AutocompleteField "Country"
        And continues

        # radios-field
        Then the user should be at URL "radios-field"
        And should see heading "RadiosField Example"
        And the page is analyzed for accessibility
        When the user selects "Option one"
        And continues

        # conditional-page
        Then the user should be at URL "conditional-page"
        And should see heading "Conditional Page Example"
        And the page is analyzed for accessibility
        When the user continues

        # checkboxes-field
        Then the user should be at URL "checkboxes-field"
        And should see heading "CheckboxesField Example"
        And the page is analyzed for accessibility
        When the user selects the following
            | Option two   |
            | Option three |
        And continues

        # checkboxes-follow-up (conditional on Option three)
        Then the user should be at URL "checkboxes-follow-up"
        And should see heading "Checkbox follow-up"
        And the page is analyzed for accessibility
        When the user continues

        # declaration-field
        Then the user should be at URL "declaration-field"
        And should see heading "DeclarationField Example"
        And the page is analyzed for accessibility
        When the user selects "I confirm I have read and understood this guidance"
        And continues

        # number-field-validation
        Then the user should be at URL "number-field-validation"
        And should see heading "NumberField with validation"
        And the page is analyzed for accessibility
        When the user enters "100,000" for "Enter amount"
        And continues

        # number-field-routing
        Then the user should be at URL "number-field-routing"
        And should see heading "NumberField with conditional routing"
        And the page is analyzed for accessibility
        When the user enters "50,000" for "Enter amount that may divert the journey"
        And continues

        # date-parts-field
        Then the user should be at URL "date-parts-field"
        And should see heading "DatePartsField Example"
        And the page is analyzed for accessibility
        When the user enters the date in a week for DatePartsField "datePartsField"
        And continues

        # month-year-field
        Then the user should be at URL "month-year-field"
        And should see heading "MonthYearField Example"
        And the page is analyzed for accessibility
        When the user enters month "08" and year "2025" for MonthYearField "monthYearField"
        And continues

        # select-field
        Then the user should be at URL "select-field"
        And should see heading "SelectField Example"
        And the page is analyzed for accessibility
        When the user selects "Option three" for "Select option"
        And continues

        # multiline-text-field
        Then the user should be at URL "multiline-text-field"
        And should see label heading "MultilineTextField Example"
        And the page is analyzed for accessibility
        When the user enters "Lorem ipsum" for MultilineTextField "MultilineTextField Example"
        And continues

        # email-address-field
        Then the user should be at URL "email-address-field"
        And should see label heading "EmailAddressField Example"
        And the page is analyzed for accessibility
        When the user enters "test@example.com" for "EmailAddressField Example"
        And continues

        # telephone-number-field
        Then the user should be at URL "telephone-number-field"
        And should see label heading "TelephoneNumberField Example"
        And the page is analyzed for accessibility
        When the user enters "01234 567890" for "TelephoneNumberField Example"
        And continues

        # uk-address-field
        Then the user should be at URL "uk-address-field"
        And should see heading "UkAddressField Example"
        And the page is analyzed for accessibility
        When the user enters the following
            | FIELD          | VALUE            |
            | Address line 1 | 1 Example Street |
            | Town or city   | Exampleton       |
            | Postcode       | EX1 1EX          |
        And continues

        # location-components
        Then the user should be at URL "location-components"
        And should see heading "Location components Example"
        And the page is analyzed for accessibility
        When the user enters the following
            | FIELD                      | VALUE        |
            | Easting                    | 530000       |
            | Northing                   | 180000       |
            | OS national grid reference | ST 678 678   |
            | National Grid field number | NG 1234 5678 |
            | Latitude                   | 51.519450    |
            | Longitude                  | -0.127758    |
        And the user adds a point named "Example location" for GeospatialField "GeospatialField"
        And continues

        # hidden-field
        Then the user should be at URL "hidden-field"
        And should see heading "HiddenField Example"
        And the page is analyzed for accessibility
        When the user continues

        # multi-field-form
        Then the user should be at URL "multi-field-form"
        And should see heading "Multi Field Form Example"
        And the page is analyzed for accessibility
        When the user enters the following
            | FIELD               | VALUE               |
            | Project name        | Test project        |
            | Project description | Project description |
            | Project budget      | 50,000.50           |
        And continues

        # repeat-page (item entry)
        Then the user should be at URL "repeat-page"
        And should see heading "RepeatPage Example"
        And the page is analyzed for accessibility
        When the user enters the following
            | FIELD     | VALUE                  |
            | Item name | Applicant's first item |
            | Amount    | 1,000.25               |
        And continues

        # repeat-page (list summary)
        Then the user should be at URL "repeat-page"
        And should see heading "You have added 1 item"
        And the page is analyzed for accessibility
        When the user clicks button "Add another"

        # repeat-page (second item entry)
        Then the user should be at URL "repeat-page"
        And should see heading "RepeatPage Example"
        When the user enters the following
            | FIELD     | VALUE                   |
            | Item name | Applicant's second item |
            | Amount    | 2,000                   |
        And continues

        # repeat-page (list summary)
        Then the user should be at URL "repeat-page"
        And should see heading "You have added 2 items"
        And the page is analyzed for accessibility
        When the user continues

        # select-land-parcel
        Then the user should be at URL "select-land-parcel"
        And should see heading "Select all the eligible land parcels for the location of your woodland"
        And the page is analyzed for accessibility
        And the user should see land parcels in alphanumeric order
        When the user selects the following
            | SD6252 7537 |
            | SD6351 8781 |
            | SD6352 8774 |
        And continues

        # land-parcel-description
        Then the user should be at URL "land-parcel-description"
        When the user enters "Original land parcels" for "Land parcel description"
        And continues

        # summary
        Then the user should be at URL "summary"
        And should see heading "Check your answers"
        And should not see an answer labelled "Hidden field"
        And the page is analyzed for accessibility
        Then the user should see the following answers
            | QUESTION                   | ANSWER                                             |
            | Yes or No                  | Yes                                                |
            | Country                    | England                                            |
            | Radio option               | Option one                                         |
            | Checkbox options           | Option two                                         |
            |                            | Option three                                       |
            | Guidance declaration       | I confirm I have read and understood this guidance |
            | Enter amount               | £100,000                                           |
            | Routing amount             | £50,000                                            |
            | Date                       | {DATE IN A WEEK}                                   |
            | Month and year             | August 2025                                        |
            | Select option              | Option three                                       |
            | Description                | Lorem ipsum                                        |
            | Email address              | test@example.com                                   |
            | Telephone number           | 01234 567890                                       |
            | Address                    | 1 Example Street                                   |
            |                            | Exampleton                                         |
            |                            | EX1 1EX                                            |
            | Easting and northing       | Easting: 530000                                    |
            |                            | Northing: 180000                                   |
            | OS grid reference          | ST 678 678                                         |
            | National Grid field number | NG 1234 5678                                       |
            | Latitude and longitude     | Latitude: 51.51945                                 |
            |                            | Longitude: -0.127758                               |
            | GeospatialField            | Added 1 location                                   |
            | Project name               | Test project                                       |
            | Project description        | Project description                                |
            | Project budget             | £50,000.50                                         |
            | Select land parcels        | SD6252-7537, SD6351-8781, SD6352-8774              |
            | Land parcel description    | Original land parcels                              |
        And should see the following summary cards
            | CARD   | QUESTION  | ANSWER                  |
            | Item 1 | Item name | Applicant's first item  |
            |        | Amount    | £1,000.25               |
            | Item 2 | Item name | Applicant's second item |
            |        | Amount    | £2,000                  |
        When the user chooses to change their summary answer to question "Country"

        # autocomplete-field
        Then the user should be at URL "autocomplete-field"
        And the page is analyzed for accessibility
        When the user selects "Wales" for AutocompleteField "Country"
        And continues

        # summary
        Then the user should be at URL "summary"
        And the page is analyzed for accessibility
        Then the user should see the following answers
            | QUESTION                   | ANSWER                                             |
            | Yes or No                  | Yes                                                |
            | Country                    | Wales                                              |
            | Radio option               | Option one                                         |
            | Checkbox options           | Option two                                         |
            |                            | Option three                                       |
            | Guidance declaration       | I confirm I have read and understood this guidance |
            | Enter amount               | £100,000                                           |
            | Routing amount             | £50,000                                            |
            | Date                       | {DATE IN A WEEK}                                   |
            | Month and year             | August 2025                                        |
            | Select option              | Option three                                       |
            | Description                | Lorem ipsum                                        |
            | Email address              | test@example.com                                   |
            | Telephone number           | 01234 567890                                       |
            | Address                    | 1 Example Street                                   |
            |                            | Exampleton                                         |
            |                            | EX1 1EX                                            |
            | Easting and northing       | Easting: 530000                                    |
            |                            | Northing: 180000                                   |
            | OS grid reference          | ST 678 678                                         |
            | National Grid field number | NG 1234 5678                                       |
            | Latitude and longitude     | Latitude: 51.51945                                 |
            |                            | Longitude: -0.127758                               |
            | GeospatialField            | Added 1 location                                   |
            | Project name               | Test project                                       |
            | Project description        | Project description                                |
            | Project budget             | £50,000.50                                         |
            | Select land parcels        | SD6252-7537, SD6351-8781, SD6352-8774              |
            | Land parcel description    | Original land parcels                              |
        And should see the following summary cards
            | CARD   | QUESTION  | ANSWER                  |
            | Item 1 | Item name | Applicant's first item  |
            |        | Amount    | £1,000.25               |
            | Item 2 | Item name | Applicant's second item |
            |        | Amount    | £2,000                  |

        # keeping the same parcels should not invalidate the dependent answer
        When the user chooses to change their summary answer to question "Select land parcels"
        Then the user should be at URL "select-land-parcel"
        When the user continues
        Then the user should be at URL "summary"
        And should see answer "Original land parcels" for question "Land parcel description"

        # changing parcels should invalidate the saved description and require a new answer
        When the user chooses to change their summary answer to question "Select land parcels"
        Then the user should be at URL "select-land-parcel"
        When the user selects the following
            | SD6351 8781 |
        And continues
        Then the user should be at URL "land-parcel-description"
        And should see value "" for "Land parcel description"
        When the user enters "Amended land parcels" for "Land parcel description"
        And continues
        Then the user should be at URL "summary"
        And should see answer "SD6351-8781" for question "Select land parcels"
        And should see answer "Amended land parcels" for question "Land parcel description"
        When the user continues

        # declaration
        Then the user should be at URL "declaration"
        And should see heading "Confirm and send"
        And the page is analyzed for accessibility
        When the user confirms and sends with CDP adding the x-cdp-request-id header

        # confirmation
        Then the user should be at URL "confirmation"
        And should see heading "Details submitted"
        And the page is analyzed for accessibility
        And should see an "EGWA" reference number for their application
        And the user should not see a notification banner
        When the user clicks on "View / Print submitted application (opens in new tab)"
        Then a new tab should be opened at URL "print-submitted-application" and closed by the user

        # print-submitted-application
        Given the user navigates to "/example-grant-with-auth/print-submitted-application"
        Then the user should see heading "Example grant with auth application"
        And should not see an answer labelled "Hidden field"
        And the page is analyzed for accessibility
        And the user should not see a notification banner
        Then the user should see the following submitted application details
            | Application number         | {REFERENCE NUMBER}                                 |
            | Applicant details          |                                                    |
            | Title                      | {ANY}                                              |
            | First name                 | {ANY}                                              |
            | Middle name                | {ANY}                                              |
            | Last name                  | {ANY}                                              |
            | Business name              | {ANY}                                              |
            | Address 1                  | {ANY}                                              |
            | Address 2                  | {ANY}                                              |
            | City                       | {ANY}                                              |
            | Postcode                   | {ANY}                                              |
            | SBI number                 | {ANY}                                              |
            | Email address              | {ANY}                                              |
            | Submitted answers          |                                                    |
            | Yes or No                  | Yes                                                |
            | Country                    | Wales                                              |
            | Radio option               | Option one                                         |
            | Checkbox options           | Option two, Option three                           |
            | Guidance declaration       | I confirm I have read and understood this guidance |
            | Enter amount               | £100,000                                           |
            | Routing amount             | £50,000                                            |
            | Date                       | {DATE IN A WEEK}                                   |
            | Month and year             | August 2025                                        |
            | Select option              | Option three                                       |
            | Description                | Lorem ipsum                                        |
            | Email address              | test@example.com                                   |
            | Telephone number           | 01234 567890                                       |
            | Address                    | 1 Example Street, Exampleton, EX1 1EX              |
            | Easting and northing       | 530000, 180000                                     |
            | OS grid reference          | ST 678 678                                         |
            | National Grid field number | NG 1234 5678                                       |
            | Latitude and longitude     | 51.51945, -0.127758                                |
            | Project name               | Test project                                       |
            | Project description        | Project description                                |
            | Project budget             | £50,000.50                                         |
            | Select land parcels        | SD6351-8781                                        |
            | Land parcel description    | Amended land parcels                               |
        And should see the following summary cards
            | CARD   | QUESTION  | ANSWER                  |
            | Item 1 | Item name | Applicant's first item  |
            |        | Amount    | £1,000.25               |
            | Item 2 | Item name | Applicant's second item |
            |        | Amount    | £2,000                  |
        And should see the following configurable content
            | Configurable content                                                                                                                       |
            | This is an example of configurable content on the print page, defined via the configurablePrintContent property in the form YAML metadata. |
            | It supports HTML markup and the example-grant-with-auth placeholder.                                                                       |
        And should see button "Print this page"

        # validate GAS submission
        And the GAS submission should be valid against the "example-grant-with-auth" schema
        And the GAS submission should include the x-cdp-request-id header
