// A "?" keeps its text out of the markup until it is opened, so a server render never contains the sentences behind it. With
// `helpTips.open` set, every "?" renders opened and those sentences are read like the rest of the screen; every other render keeps
// the real, closed "?". A screen test mocks the component with this and sets the flag around the render it wants:
//
//   vi.mock('../../components/HelpTip', async (importOriginal) => (await import('../../test-support/helpTipMock')).mockHelpTip(await importOriginal()))
//   ...
//   helpTips.open = true
//   try { html = renderToString(...) } finally { helpTips.open = false }

import type { ComponentType } from 'react'
import type * as HelpTipModule from '../components/HelpTip'

export const helpTips = { open: false }

export function mockHelpTip(real: typeof HelpTipModule): typeof HelpTipModule {
  const RealHelpTip = real.HelpTip as ComponentType<HelpTipModule.HelpTipProps>
  return {
    ...real,
    HelpTip: (props: HelpTipModule.HelpTipProps) =>
      helpTips.open ? (
        <span data-testid="help-open">
          {props.paragraphs.map((paragraph, i) => (
            <span key={i}>{paragraph}</span>
          ))}
        </span>
      ) : (
        <RealHelpTip {...props} />
      ),
  }
}
