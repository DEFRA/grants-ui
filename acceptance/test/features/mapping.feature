Feature: Mapping

    Scenario: User selects land parcels from a map
        Given there is no application data for SBI "800000012" and grant "example-grant-with-map"

        # start
        Given the user navigates to "/example-grant-with-map"
        And logs in as CRN "9000000014"
        Then the user should see heading "Apply for Example Grant with Map"
        When the user clicks on "Start now"

        # select-land-parcel
        Then the user should be at URL "select-land-parcel"
        And should see heading "Select a land parcel"
        Given the map has the following land parcels available for selection
            | PARCEL      | HECTARES |
            | SD6352-8774 | 11.1006  |
            | SD6351-8781 | 68.0498  |
        Then the user should see "Test Juniper Fold Farm" has 2 available land parcels totalling "79.1504" hectares

        # select a land parcel
        When the user selects parcel "SD6351 8781" of area "68.0498" hectares on the map
        Then the user should see "SD6351 8781" totalling "68.0498" hectares in the selected parcel summary

        # clear selection
        When the user decides to change their selected parcel
        Then the user should not see a selected parcel summary

        # select a different land parcel. SD6352 8774 is carried forward because
        # SD6351 8781 has no action with land left, so Continue is rejected here.
        When the user selects parcel "SD6352 8774" of area "11.1006" hectares on the map
        Then the user should see "SD6352 8774" totalling "11.1006" hectares in the selected parcel summary
        And continues

        # select-actions-for-land-parcel
        Then the user should be at URL "select-actions-for-land-parcel"
        And should see heading "Select actions for this land parcel"

    Scenario: User exiting without choosing actions should resume on the select land parcel page
        Given there is no application data for SBI "800000023" and grant "example-grant-with-map"

        # start
        Given the user navigates to "/example-grant-with-map"
        And logs in as CRN "9000000032"
        Then the user should see heading "Apply for Example Grant with Map"
        When the user clicks on "Start now"

        # select-land-parcel
        Then the user should be at URL "select-land-parcel"
        And should see heading "Select a land parcel"
        # WBD1_26 is available on this parcel, so Continue reaches action selection.
        Given the map has the following land parcels available for selection
            | PARCEL      | HECTARES |
            | SD5349-3815 | 6.3614   |
        When the user selects parcel "SD5349 3815" of area "6.3614" hectares on the map
        Then the user should see "SD5349 3815" totalling "6.3614" hectares in the selected parcel summary
        And continues

        # select-actions-for-land-parcel
        Then the user should be at URL "select-actions-for-land-parcel"
        # no action selected

        # reload the browser session and resume the journey
        Given the user starts a new browser session
        And navigates to "/example-grant-with-map"
        And logs in as CRN "9000000032"

        # resume should return to select-land-parcel, not select-actions-for-land-parcel
        Then the user should be at URL "select-land-parcel"

    Scenario: User selects land parcels from the paginated single and multi-select text list alternatives to the map
        Given there is no application data for SBI "800000032" and grant "example-grant-with-map"

        # start
        Given the user navigates to "/example-grant-with-map"
        And logs in as CRN "9000000041"
        Then the user should see heading "Apply for Example Grant with Map"
        When the user clicks on "Start now"

        # select-land-parcel, map view by default
        Then the user should be at URL "select-land-parcel"
        And should see heading "Select a land parcel"
        And should see the land parcels on a map

        # switch to the list view
        When the user clicks on "Show as a list"
        Then the user should see the following land parcels as a list
            | PARCEL      | TOTAL AREA  | STATUS |
            | NY1215 1016 | 308.6793 ha |        |
            | SD5349 3815 | 6.3614 ha   |        |
            | SD5851 3232 | 42.2833 ha  |        |
            | SD5949 6060 | 681.6199 ha |        |
            | SD6049 5684 | 4.6830 ha   |        |
            | SD6050 3851 | 2.0376 ha   |        |
            | SD6050 9265 | 7.8436 ha   |        |
            | SD6050 9840 | 0.8242 ha   |        |
            | SD6150 4796 | 0.3067 ha   |        |
            | SD6150 5078 | 2.8920 ha   |        |
            | SD6150 8088 | 0.4432 ha   |        |
            | SD6150 8778 | 0.2202 ha   |        |
            | SD6150 8972 | 0.6489 ha   |        |
            | SD6151 1717 | 233.4926 ha |        |
            | SD6250 0998 | 1.7798 ha   |        |
            | SD6251 2638 | 0.8531 ha   |        |
            | SD6251 4625 | 1.0140 ha   |        |
            | SD6251 4796 | 1.8591 ha   |        |
            | SD6251 7174 | 8.9349 ha   |        |
            | SD6251 7605 | 0.7098 ha   |        |
        And should see "Showing 1 to 20 of 45 parcels"
        And should see "Test Hawthorn Gill Farm" has 45 available land parcels totalling "1444.2670" hectares

        # search above the map and the list, for a parcel that does not exist
        And should see "Search by land parcel reference"
        When the user enters "INVALID999" for "Search by land parcel reference"
        Then the user should see "No matching land parcels"

        # clear the search
        When the user clicks on "Clear your search"
        Then the user should see the following land parcels as a list
            | PARCEL      | TOTAL AREA  | STATUS |
            | NY1215 1016 | 308.6793 ha |        |
            | SD5349 3815 | 6.3614 ha   |        |
            | SD6251 8952 | 0.7196 ha   |        |

        # selecting a parcel expands its details
        When the user selects "NY1215 1016"
        Then the user should see the following details for land parcel "NY1215 1016" in the list
            | FIELD             | VALUE       |
            | Total area        | 308.6793 ha |
            | Available actions | 5           |
        And should see the following requirements for land parcel "NY1215 1016" in the list
            | Some actions require:                                  |
            | site of special scientific interest (SSSI) consent     |
            | a Historic Environment Farm Environment Record (HEFER) |

        # page forward, selecting a parcel on page 2
        When the user clicks "Next page" in the land parcel pagination
        Then the user should see the following land parcels as a list
            | PARCEL      | TOTAL AREA  | STATUS |
            | SD6251 7889 | 0.3572 ha   |        |
            | SD6251 8047 | 1.5728 ha   |        |
            | SD6251 8726 | 8.3080 ha   |        |
            | SD6251 8789 | 5.2698 ha   |        |
            | SD6251 8868 | 0.1889 ha   |        |
            | SD6251 8952 | 0.7196 ha   |        |
            | SD6251 9215 | 0.2104 ha   |        |
            | SD6251 9232 | 1.1608 ha   |        |
            | SD6251 9456 | 0.1460 ha   |        |
            | SD6251 9751 | 0.0359 ha   |        |
            | SD6251 9949 | 0.0261 ha   |        |
            | SD6252 2415 | 64.1389 ha  |        |
            | SD6252 3622 | 0.5482 ha   |        |
            | SD6252 5174 | 12.2583 ha  |        |
            | SD6252 5509 | 1.8477 ha   |        |
            | SD6252 6030 | 10.6865 ha  |        |
            | SD6252 6685 | 18.1473 ha  |        |
            | SD6252 7537 | 0.3361 ha   |        |
            | SD6252 8023 | 0.4578 ha   |        |
            | SD6252 8442 | 3.6248 ha   |        |
        And should see "Showing 21 to 40 of 45 parcels"
        When the user selects "SD6251 8952"
        Given the user navigates to "/example-grant-with-map/select-land-parcel?parcelPage=2"
        Then the user should see land parcel "SD6251 8952" selected in the list
        When the user clicks "Next page" in the land parcel pagination
        Then the user should see the following land parcels as a list
            | PARCEL      | TOTAL AREA  | STATUS |
            | SD6252 9638 | 1.3588 ha   |        |
            | SD6351 0050 | 0.1118 ha   |        |
            | SD6351 0161 | 2.4360 ha   |        |
            | SD6351 0615 | 2.5984 ha   |        |
            | SD6351 0839 | 0.2343 ha   |        |
        And should see "Showing 41 to 45 of 45 parcels"

        # page back, the selection on page 2 is kept
        When the user clicks "Previous page" in the land parcel pagination
        Then the user should see "Showing 21 to 40 of 45 parcels"
        And should see land parcel "SD6251 8952" selected in the list

        # select a different parcel on page 1
        When the user clicks "Page 1" in the land parcel pagination
        Then the user should see "Showing 1 to 20 of 45 parcels"
        When the user selects "SD5349 3815"
        Then the user should see the following details for land parcel "SD5349 3815" in the list
            | FIELD             | VALUE     |
            | Total area        | 6.3614 ha |
            | Available actions | 1         |
        And should see the following requirements for land parcel "SD5349 3815" in the list
            | Some actions require:                              |
            | site of special scientific interest (SSSI) consent |
        And continues

        # select-actions-for-land-parcel
        Then the user should be at URL "select-actions-for-land-parcel"
        And should see the following selected land parcel
            | FIELD            | VALUE           |
            | Parcel reference | SD5349 3815     |
            | Total area       | 6.3614 hectares |
        When the user selects action "WBD1_26"
        And enters "1" ponds for action "WBD1_26"
        And continues

        # confirm-land-and-actions
        Then the user should be at URL "confirm-land-and-actions"
        When the user clicks on "Add another land parcel"

        # select-land-parcel, the list view is remembered and the added parcel is tagged
        Then the user should be at URL "select-land-parcel"
        And should see the following land parcels as a list
            | PARCEL      | TOTAL AREA  | STATUS               |
            | NY1215 1016 | 308.6793 ha |                      |
            | SD5349 3815 | 6.3614 ha   | Added to application |
            | SD5851 3232 | 42.2833 ha  |                      |
            | SD5949 6060 | 681.6199 ha |                      |
            | SD6049 5684 | 4.6830 ha   |                      |
            | SD6050 3851 | 2.0376 ha   |                      |
            | SD6050 9265 | 7.8436 ha   |                      |
            | SD6050 9840 | 0.8242 ha   |                      |
            | SD6150 4796 | 0.3067 ha   |                      |
            | SD6150 5078 | 2.8920 ha   |                      |
            | SD6150 8088 | 0.4432 ha   |                      |
            | SD6150 8778 | 0.2202 ha   |                      |
            | SD6150 8972 | 0.6489 ha   |                      |
            | SD6151 1717 | 233.4926 ha |                      |
            | SD6250 0998 | 1.7798 ha   |                      |
            | SD6251 2638 | 0.8531 ha   |                      |
            | SD6251 4625 | 1.0140 ha   |                      |
            | SD6251 4796 | 1.8591 ha   |                      |
            | SD6251 7174 | 8.9349 ha   |                      |
            | SD6251 7605 | 0.7098 ha   |                      |

        # back to confirm-land-and-actions without adding another parcel
        When the user clicks on "Cancel"
        Then the user should be at URL "confirm-land-and-actions"
        When the user clicks button "Save and continue"

        # select-multiple-land-parcels, the list view is remembered
        Then the user should be at URL "select-multiple-land-parcels"
        And should see heading "Select land parcels"
        And should see the following land parcels as a list
            | PARCEL      | TOTAL AREA  | STATUS               |
            | NY1215 1016 | 308.6793 ha |                      |
            | SD5349 3815 | 6.3614 ha   |                      |
            | SD5851 3232 | 42.2833 ha  |                      |
            | SD5949 6060 | 681.6199 ha |                      |
            | SD6049 5684 | 4.6830 ha   |                      |
            | SD6050 3851 | 2.0376 ha   |                      |
            | SD6050 9265 | 7.8436 ha   |                      |
            | SD6050 9840 | 0.8242 ha   |                      |
            | SD6150 4796 | 0.3067 ha   |                      |
            | SD6150 5078 | 2.8920 ha   |                      |
            | SD6150 8088 | 0.4432 ha   |                      |
            | SD6150 8778 | 0.2202 ha   |                      |
            | SD6150 8972 | 0.6489 ha   |                      |
            | SD6151 1717 | 233.4926 ha |                      |
            | SD6250 0998 | 1.7798 ha   |                      |
            | SD6251 2638 | 0.8531 ha   |                      |
            | SD6251 4625 | 1.0140 ha   |                      |
            | SD6251 4796 | 1.8591 ha   |                      |
            | SD6251 7174 | 8.9349 ha   |                      |
            | SD6251 7605 | 0.7098 ha   |                      |
        And should see "Showing 1 to 20 of 45 parcels"
        And should not see a land parcel selection summary

        # select several parcels, the selection summary lists them below the list
        When the user selects "NY1215 1016"
        And the user selects "SD6049 5684"
        Then the user should see "2 selected (313.3623 ha total)" with the following land parcels in the selection summary
            | NY1215 1016 |
            | SD6049 5684 |

        # page forward, the selection on page 1 is kept
        When the user clicks "Next page" in the land parcel pagination
        Then the user should see "Showing 21 to 40 of 45 parcels"
        When the user selects "SD6251 8952"
        Then the user should see "3 selected (314.0819 ha total)" with the following land parcels in the selection summary
            | NY1215 1016 |
            | SD6049 5684 |
            | SD6251 8952 |

        # clear all removes every selected parcel
        When the user clicks button "Clear all"
        Then the user should not see a land parcel selection summary
        And should not see any land parcels selected in the list

        # select more parcels
        When the user clicks "Page 1" in the land parcel pagination
        And the user selects "NY1215 1016"
        And the user selects "SD5349 3815"
        Then the user should see "2 selected (315.0407 ha total)" with the following land parcels in the selection summary
            | NY1215 1016 |
            | SD5349 3815 |
        And continues

        # summary
        Then the user should be at URL "summary"
        And should see heading "Check your answers"
        And should see answer "NY1215-1016, SD5349-3815" for question "Land parcels"
