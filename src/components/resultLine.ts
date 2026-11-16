// The words a result message starts with when the lab has nothing to draw. The charts' "nothing to draw" sentences point at them by
// these words instead of by where the message sits ("above", "at the top of the results"), since the message moves with the layout
// (two columns from 1440, #40). The line above the chart (ReliabilityLine) and the run status (RunStatus) start their message with
// the same constants, so the name a chart gives and the words on the screen cannot drift apart.

/** The reliability line when no portfolio could be calculated: "결과가 없습니다. <the first reason>". */
export const NO_RESULT_LEAD = '결과가 없습니다.'

/** The reliability line and the run status when the engine itself failed: "계산하지 못했습니다. <the error>". */
export const ENGINE_ERROR_LEAD = '계산하지 못했습니다.'

/** What a chart with no calculated portfolio says about where to read why, appended to its own "nothing to draw" sentence. */
export const REASON_IS_IN_THE_RESULT_LINE = `이유는 “${NO_RESULT_LEAD}”나 “${ENGINE_ERROR_LEAD}”로 시작하는 안내에 있습니다.`
