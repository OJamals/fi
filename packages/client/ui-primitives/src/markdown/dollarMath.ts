/** Restrict upstream single-dollar inline math to Pandoc's delimiter rule so currency amounts stay text. */

import { math } from 'micromark-extension-math'
import { asciiDigit } from 'micromark-util-character'
import { codes } from 'micromark-util-symbol'
import type { Construct, Extension, State, Tokenizer } from 'micromark-util-types'

// oxlint-disable typescript/no-this-alias -- micromark binds tokenizer context only on the outer callback.

const upstream = math()

// `Extension` also allows a missing entry or a list; `math()` registers one text construct for the dollar sign.
const upstreamMathText = upstream.text?.[codes.dollarSign] as Construct

/**
 * Accept or reject the candidate upstream closed. Upstream closes a
 * single-dollar opener at the next lone dollar, so rejecting there leaves the
 * opener literal and lets that next dollar open its own candidate. Scanning on
 * instead would read `$5 when $x$` as one formula.
 */
const tokenizeDollarMathText: Tokenizer = function (effects, ok, nok) {
  const self = this
  const start = self.now()
  return upstreamMathText.tokenize.call(self, effects, closed, nok)

  function closed(code: number | null): State | undefined {
    const source = self.sliceSerialize({ start, end: self.now() })
    const single = source[1] !== '$'
    const padded = /^\$\s|\s\$$/.test(source)
    return single && (padded || asciiDigit(code)) ? nok(code) : ok(code)
  }
}

const dollarMathExtension: Extension = {
  ...upstream,
  text: { [codes.dollarSign]: { ...upstreamMathText, tokenize: tokenizeDollarMathText } },
}

/**
 * `micromark-extension-math` with Pandoc's `tex_math_dollars` rule on
 * single-dollar inline math: the opening dollar must be followed by a
 * non-space, and the closing dollar must be preceded by a non-space and not
 * followed by a digit. Double-dollar math is unchanged. Register it instead of
 * `math()`, not beside it: micromark would fall back to the upstream construct
 * for every candidate this one rejects.
 * @returns The micromark syntax extension.
 */
export function dollarMath(): Extension {
  return dollarMathExtension
}
