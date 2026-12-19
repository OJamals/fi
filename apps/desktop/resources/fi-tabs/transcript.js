/** The panel renders text only. Action metadata stays out of the transcript and the clipboard. */
import { browserUpdate, marker, tabContext } from './page.js'

const fence = '```fi-action'

/**
 * Bind the transcript to one side panel. History never dispatches a page action.
 * @param t Chrome message lookup.
 * @returns Message, scroll and streaming controls for the current panel.
 */
export function transcript(t) {
  const feed = document.getElementById('feed')
  const messages = document.getElementById('messages')
  const latest = document.getElementById('latest')
  const draft = document.getElementById('draft')
  const copy = document.getElementById('copyReply').content
  let frame
  let answer = ''
  let visible = 0
  let complete = false

  function sticky() {
    return feed.scrollHeight - feed.clientHeight - feed.scrollTop < 65
  }
  function scrollToLatest() {
    feed.scrollTop = feed.scrollHeight
    latest.hidden = true
  }
  function updateJump() {
    latest.hidden = !messages.childElementCount || sticky()
  }
  latest.onclick = scrollToLatest
  feed.onscroll = updateJump
  new ResizeObserver(updateJump).observe(feed)

  // Hold a possible fence across chunks. Once it starts, even a long action needs no more DOM writes.
  function paint() {
    frame = undefined
    const end = answer.indexOf(fence, visible)
    complete = end >= 0
    let length = complete ? end : answer.length
    if (!complete) {
      for (let tail = Math.min(fence.length - 1, length - visible); tail > 0; tail--) {
        if (answer.endsWith(fence.slice(0, tail))) { length -= tail; break }
      }
    }
    if (length <= visible) return
    const scroll = sticky()
    const text = answer.slice(visible, length)
    if (draft.firstChild) draft.firstChild.appendData(text)
    else draft.textContent = text
    visible = length
    if (scroll) scrollToLatest()
    else updateJump()
  }
  function addDelta(text) {
    answer += text
    if (!complete) frame ??= requestAnimationFrame(paint)
  }
  function setDraft(text) {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    answer = text
    visible = 0
    complete = false
    draft.textContent = ''
    if (text) paint()
  }
  function copyButton(text) {
    const button = copy.firstElementChild.cloneNode(true)
    button.title = t('copyReply')
    button.setAttribute('aria-label', button.title)
    const status = button.querySelector('span')
    let timer
    button.onclick = async () => {
      if (button.disabled) return
      clearTimeout(timer)
      button.disabled = true
      try {
        await navigator.clipboard.writeText(text)
        status.textContent = t('copied')
      } catch {
        status.textContent = t('copyFailed')
      } finally {
        button.disabled = false
        timer = setTimeout(() => { status.textContent = '' }, 2500)
      }
    }
    return button
  }
  function render(row) {
    const article = document.createElement('article')
    article.dir = 'auto'
    const add = (tag, text) => {
      const el = document.createElement(tag)
      el.textContent = text
      article.append(el)
    }
    if (row.user) {
      article.className = 'user'
      const desktopTab = row.text.endsWith(tabContext)
      const [text, page] = desktopTab ? [row.text.slice(0, -tabContext.length)] : row.text.split(marker)
      if ((page || row.attached) && text === browserUpdate) {
        article.className = 'observation'
        add('small', t('observed'))
        return article
      }
      article.textContent = text || t('empty')
      if (desktopTab) add('small', t('computerUse'))
      if (page || row.attached) add('small', t('pageIncluded'))
      return article
    }
    const text = row.text.split(fence, 1)[0].trim()
    if (!text && row.text.includes(fence)) article.textContent = t('proposalOnly')
    for (const part of text.split(/(```[\s\S]*?```|\*\*[^*]+\*\*)/gu)) {
      if (part.startsWith('```') && part.endsWith('```') && part.length >= 6) add('pre', part.slice(3, -3).trim())
      else if (part.startsWith('**') && part.endsWith('**') && part.length > 4) add('strong', part.slice(2, -2))
      else if (part) article.append(part)
    }
    if (text) article.append(copyButton(text))
    return article
  }
  function append(row) {
    const scroll = row.user || sticky()
    if (!row.user) setDraft('')
    messages.append(render(row))
    if (scroll) scrollToLatest()
    else updateJump()
  }
  function showReview() {
    const scroll = sticky()
    document.getElementById('review').hidden = false
    if (scroll) scrollToLatest()
    else updateJump()
  }
  function clear() {
    messages.replaceChildren()
    latest.hidden = true
    setDraft('')
  }
  function history(rows, earlier, more, stream) {
    const offset = feed.scrollHeight - feed.scrollTop
    if (!earlier) {
      clear()
      setDraft(stream ?? '')
    }
    const older = document.getElementById('older')
    older.hidden = !more
    older.disabled = false
    messages.prepend(...rows.map(render))
    feed.scrollTop = earlier ? feed.scrollHeight - offset : feed.scrollHeight
    updateJump()
  }
  return { addDelta, setDraft, clear, append, history, showReview, get answer() { return answer } }
}
