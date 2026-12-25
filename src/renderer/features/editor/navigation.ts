export function editorScroller(root: HTMLElement) {
  for (let parent = root.parentElement; parent; parent = parent.parentElement) {
    if (/^(auto|scroll|overlay)$/.test(getComputedStyle(parent).overflowY)) return parent
  }
  return document.documentElement
}

export function scrollBehavior(): ScrollBehavior {
  return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
}

// Searching or following a heading must never edit a collapsed toggle or
// create undo steps. Ask the containing NodeViews to reveal it locally.
export const revealToggle = 'hjm:reveal-toggle'

export function revealBlock(target: Element) {
  for (let parent = target.parentElement; parent; parent = parent.parentElement) {
    if (parent.matches('.ed-toggle-body[inert]')) parent.dispatchEvent(new Event(revealToggle))
  }
}
