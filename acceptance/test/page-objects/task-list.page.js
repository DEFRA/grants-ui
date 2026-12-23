export default class TaskListPage {
  constructor(page) {
    this.page = page
  }

  async groupsOfQuestions() {
    const groupHeadings = this.page.locator('h2[id^="task-list-"]')
    const count = await groupHeadings.count()
    const groups = []
    for (let i = 0; i < count; i++) {
      const heading = groupHeadings.nth(i)
      const groupName = (await heading.textContent()).trim()
      const tasks = await this.#getQuestionsForGroup(groupName)
      groups.push({ groupName, tasks })
    }
    return groups
  }

  sectionList(groupName) {
    return this.page.getByRole('list', { name: groupName, exact: true })
  }

  async selectTask(taskName) {
    await this.page.locator(`//a[contains(text(),'${taskName}')]`).click()
  }

  async tasksWithoutQuestions() {
    const liElements = this.page.locator("//ul[@class='govuk-task-list']/li")
    const count = await liElements.count()
    const tasks = []
    for (let i = 0; i < count; i++) {
      const li = liElements.nth(i)
      const taskName = (await li.locator('.govuk-task-list__name-and-hint > :first-child').textContent()).trim()
      const status = (await li.locator('div.govuk-task-list__status').textContent()).trim()
      tasks.push({ taskName, status })
    }
    return tasks
  }

  async #getQuestionsForGroup(groupName) {
    const liElements = this.sectionList(groupName).getByRole('listitem')
    const count = await liElements.count()
    const tasks = []
    for (let i = 0; i < count; i++) {
      const li = liElements.nth(i)
      const taskName = (await li.locator('.govuk-task-list__name-and-hint > :first-child').textContent()).trim()
      const status = (await li.locator('div.govuk-task-list__status').textContent()).trim()
      tasks.push({ taskName, status })
    }
    return tasks
  }
}
