export function dialogDocument(confirm) {
  function element(tag) {
    return {
      tag,
      children: [],
      append(child) {
        this.children.push(child)
      },
      setAttribute() {},
      remove() {},
      focus() { doc.activeElement = this },
      closest() { return null },
      querySelector(tag) {
        return this.children.find((child) => child.tag === tag)
      },
      showModal() {
        if (!confirm) return
        const accepted = confirm(this.querySelector('p').textContent)
        const buttons = this.querySelector('div').children
        buttons[accepted ? buttons.length - 1 : 0].onclick()
      },
      close(action) {
        this.returnValue = action
        this.onclose()
      },
    }
  }
  const doc = { createElement: element, body: element('body'), querySelector: () => null }
  return doc
}
