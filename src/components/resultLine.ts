// The words a result message starts with when the lab has nothing to draw. The results' "nothing to draw" sentence points at them by
// these words instead of by where the message sits ("above", "at the top of the results"), since the message moves with the layout
// (two columns from 1440, #40). The reliability line (ReliabilityLine) starts its message with the same constants, so the name the
// sentence gives and the words on the screen cannot drift apart. The run status does not repeat the line (#53).

/** The reliability line when no portfolio could be calculated: "결과가 없습니다. <the first reason>". */
export const NO_RESULT_LEAD = '결과가 없습니다.'

/** The reliability line when the engine itself failed: "계산하지 못했습니다. <the error>". */
export const ENGINE_ERROR_LEAD = '계산하지 못했습니다.'

/** Where to read why nothing was calculated, appended to the "nothing to draw" sentence. */
export const REASON_IS_IN_THE_RESULT_LINE = `이유는 “${NO_RESULT_LEAD}”나 “${ENGINE_ERROR_LEAD}”로 시작하는 안내에 있습니다.`

/** Said once, in the results, when no portfolio was calculated. The charts then keep their titles and say nothing (#53: the same
 * sentence once on a screen, docs/design/screen-structure.md). */
export const NOTHING_TO_DRAW = `계산에 성공한 포트폴리오가 없어 그래프를 그릴 수 없습니다. ${REASON_IS_IN_THE_RESULT_LINE}`
