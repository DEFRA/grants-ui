export default class DefraAccountBar {
  constructor(page) {
    const accountBar = page.locator('.defra-account-bar')
    this.page = page
    this.organisation = accountBar.locator(
      '.defra-account-bar__headings:not(.defra-account-bar__headings--right-aligned)'
    )
    this.sbi = this.organisation.getByText('Single business identifier (SBI):')
    this.user = accountBar.locator('.defra-account-bar__headings--right-aligned')
    this.signOutLink = this.user.getByRole('link', { name: 'Sign out' })
  }

  async signOut() {
    await this.signOutLink.click()
  }
}
