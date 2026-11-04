// Korean search words for the assets, kept in the UI because data/registry/assets.json is the pipeline's and is not
// edited for a search convenience. A word here only helps find an asset; it never changes what an asset is.

const ALIASES: Readonly<Record<string, readonly string[]>> = {
  SPY: ['에스앤피', '에스앤피500', 'S&P', 'S&P500', '스탠다드앤푸어스', '스파이', '미국 대형주', '미국 전체'],
  VOO: ['에스앤피', '에스앤피500', 'S&P', 'S&P500', '스탠다드앤푸어스', '뱅가드', '미국 대형주', '미국 전체'],
  QQQ: ['나스닥', '나스닥100', '큐큐큐', '인베스코', '미국 기술주'],
  QQQM: ['나스닥', '나스닥100', '큐큐큐엠', '인베스코', '미국 기술주'],
  QLD: ['나스닥', '나스닥100', '큐엘디', '레버리지', '2배', '울트라', '프로셰어즈'],
  SCHD: ['배당', '배당성장', '배당주', '슈드', '슈왑', '다우존스 배당', '다우존스 US 배당 100'],
  SCHD_ALT_DVY: ['배당', '배당성장', '배당주', '슈드', 'DVY', '다우존스 선정 배당', '대체지표'],
  VDIGX: ['배당', '배당성장', '뱅가드', '뮤추얼펀드', '펀드', '유틸리티'],
  GLD: ['금', '골드', '금현물', '금 현물', '지엘디'],
  GLDM: ['금', '골드', '금현물', '금 현물', '미니', '지엘디엠'],
  SGOV: ['단기채', '단기국채', '국채', '미국채', '채권', '현금', '머니마켓', '티빌', 'T-bill', 'tbill', '초단기'],
}

/** Lower-case, and drop the spaces and marks people type or skip: "S&P 500", "s&p500" and "에스앤피 500" meet. */
export function normalizeSearch(text: string): string {
  return text.toLowerCase().replace(/[\s&\-_.,()/]+/g, '')
}

export function aliasesOf(assetId: string): readonly string[] {
  return ALIASES[assetId] ?? []
}
