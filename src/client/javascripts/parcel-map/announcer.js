import { CLASS_VISUALLY_HIDDEN } from './config.js'

/**
 * A visually hidden, polite live region inside the map wrapper.
 * @param {HTMLElement} wrapper
 * @returns {{ element: HTMLDivElement, announce: (text: string) => void, clear: () => void }}
 */
export function createAnnouncer(wrapper) {
  const element = document.createElement('div')
  element.className = CLASS_VISUALLY_HIDDEN
  element.setAttribute('role', 'status')
  element.setAttribute('aria-live', 'polite')
  wrapper.appendChild(element)

  return {
    element,
    announce(text) {
      element.textContent = text
    },
    clear() {
      element.textContent = ''
    }
  }
}
