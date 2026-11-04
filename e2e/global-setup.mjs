// Builds the synthetic dataset once per run and tells the workers where it is. The real data is never read.
import { writeFixture } from './fixtures/write-fixture.mjs'

export default function globalSetup() {
  process.env.PBL_E2E_FIXTURE_DIR = writeFixture()
}
