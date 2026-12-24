// The canonical API examples of the gateway crate, as parsed JSON, for the tests that answer from them. The same files
// serve the Playwright fake gateway (e2e/fixtures/account/examples.mjs) and the Rust key-set test.

import account from '../../crates/pbl-gateway/api/examples/account.json'
import contribution from '../../crates/pbl-gateway/api/examples/contribution.json'
import fills from '../../crates/pbl-gateway/api/examples/fills-summary.json'
import lifePlan from '../../crates/pbl-gateway/api/examples/life-plan.json'
import lifePlanNone from '../../crates/pbl-gateway/api/examples/life-plan.none.json'
import log from '../../crates/pbl-gateway/api/examples/log.json'
import plan from '../../crates/pbl-gateway/api/examples/plans-current.json'
import planNone from '../../crates/pbl-gateway/api/examples/plans-current.none.json'
import pushKey from '../../crates/pbl-gateway/api/examples/push-key.json'
import status from '../../crates/pbl-gateway/api/examples/status.json'
import target from '../../crates/pbl-gateway/api/examples/target.json'
import targetPost from '../../crates/pbl-gateway/api/examples/target-post.json'
import type { GatewayExamples } from '../api/memoryGateway'

export const examples: GatewayExamples = { status, account, plan, target, fills, contribution, log, targetPost, pushKey }
export const examplesNoPlan: GatewayExamples = { ...examples, plan: planNone }
export const rawExamples = { status, account, plan, planNone, target, fills, contribution, log, targetPost, pushKey, lifePlan, lifePlanNone }
