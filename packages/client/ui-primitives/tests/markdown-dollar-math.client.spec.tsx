// @vitest-environment jsdom
// Single-dollar delimiters: currency amounts stay prose, inline formulas still typeset.
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { MarkdownText } from './markdown-test-components.tsx'
import { loadKatex } from '../src/markdown/katex.tsx'

// KaTeX loads on the first math render; preloading keeps settled-math assertions synchronous.
beforeAll(async () => { await loadKatex() })

afterEach(cleanup)

/** Settled render of `source`: its visible prose and the TeX source of each formula, in order. */
function settled(source: string): { text: string; formulas: (string | null)[] } {
  const { container, unmount } = render(<MarkdownText text={source} />)
  const formulas = [...container.querySelectorAll('annotation')].map(node => node.textContent)
  for (const node of container.querySelectorAll('.katex')) node.replaceWith('∎')
  const text = container.textContent
  unmount()
  return { text, formulas }
}

describe('currency amounts', () => {
  const cases = [
    { name: 'separate words', source: 'costs $250k today and $300k next year', text: 'costs $250k today and $300k next year' },
    { name: 'a hyphenated range', source: 'between $1,000-$2,000', text: 'between $1,000-$2,000' },
    { name: 'a slash or comma list', source: '$5/$10 or $5,$10,$15', text: '$5/$10 or $5,$10,$15' },
    { name: 'parentheses and signs', source: 'was $10 ($12 before), -$5 to +$10', text: 'was $10 ($12 before), -$5 to +$10' },
    { name: 'quotes', source: '"$5" and "$10"', text: '"$5" and "$10"' },
    { name: 'a country prefix', source: 'US$5 and US$10', text: 'US$5 and US$10' },
    { name: 'a space after the sign', source: 'US$ 5 and US$ 10', text: 'US$ 5 and US$ 10' },
    { name: 'a trailing sign', source: '5$ and 10$', text: '5$ and 10$' },
    { name: 'bold text', source: '**$5** and **$10**', text: '$5 and $10' },
    { name: 'link labels', source: '[$5](https://a.example) or [$10](https://b.example)', text: '$5 or $10' },
    { name: 'a heading', source: '# $5 vs $10', text: '$5 vs $10' },
    { name: 'a list item', source: '- **Pro**: $20/mo, or $200/yr', text: 'Pro: $20/mo, or $200/yr' },
    { name: 'a soft line break', source: '$5\nand $10, up from\n$8', text: '$5\nand $10, up from\n$8' },
    { name: 'a quoted line break', source: '> $5 and\n> $10', text: '$5 and\n$10' },
    { name: 'CJK prose', source: '价格为$5，原价$10', text: '价格为$5，原价$10' },
  ]

  for (const { name, source, text } of cases) {
    it(`stay text across ${name}, streaming and settled`, () => {
      const final = settled(source)
      expect(final.formulas).toEqual([])
      expect(final.text).toContain(text)

      const live = render(<MarkdownText text="" streaming />)
      for (let end = 1; end <= source.length; end += 1) {
        live.rerender(<MarkdownText text={source.slice(0, end)} streaming />)
      }
      const streamed = live.container.innerHTML
      live.rerender(<MarkdownText text={source} />)
      expect(live.container.innerHTML).toBe(streamed)
    })
  }

  it('stay text within and across table cells', () => {
    const source = '| Plan | Price |\n| --- | --- |\n| $5 | $10 |\n| Team | $20 to $30 |'
    const { container } = render(<MarkdownText text={source} />)

    expect(container.querySelector('.katex')).toBeNull()
    expect([...container.querySelectorAll('td')].map(cell => cell.textContent))
      .toEqual(['$5', '$10', 'Team', '$20 to $30'])
  })

  it('leave a formula later in the same paragraph intact', () => {
    expect(settled('costs $5 when $x$ is 2')).toEqual({ text: 'costs $5 when ∎ is 2', formulas: ['x'] })
    expect(settled('$x$ costs $5 or $10')).toEqual({ text: '∎ costs $5 or $10', formulas: ['x'] })
    expect(settled('$5 and $$x$$')).toEqual({ text: '$5 and ∎', formulas: ['x'] })
  })
})

describe('inline formulas', () => {
  it('typeset between single dollars that touch the formula', () => {
    const cases = [
      { source: '$x$', formulas: ['x'] },
      { source: '$5x + 3$', formulas: ['5x + 3'] },
      { source: '$\\theta$', formulas: ['\\theta'] },
      { source: '($a$, $b$)-$c$', formulas: ['a', 'b', 'c'] },
      { source: '**$x$** and the $n$th', formulas: ['x', 'n'] },
      { source: '10$^{-3}$ of 5$\\mu$m', formulas: ['^{-3}', '\\mu'] },
      { source: '设$x$为', formulas: ['x'] },
      { source: '$x +\ny$', formulas: ['x +\ny'] },
    ]
    for (const { source, formulas } of cases) expect(settled(source).formulas).toEqual(formulas)
  })

  it('stay literal when a single dollar is padded or its closing dollar precedes a digit', () => {
    for (const source of ['$ x$', '$x $', '$ x $', '$x$2', '$\nx$', '$x\n$']) {
      expect(settled(source)).toEqual({ text: source, formulas: [] })
    }
  })

  it('accept padding and a following digit between double dollars', () => {
    expect(settled('a $$ x $$5')).toEqual({ text: 'a ∎5', formulas: ['x'] })
  })

  it('stay literal without a closing dollar', () => {
    expect(settled('$x')).toEqual({ text: '$x', formulas: [] })
    expect(settled('$x and $$y')).toEqual({ text: '$x and $$y', formulas: [] })
  })
})
