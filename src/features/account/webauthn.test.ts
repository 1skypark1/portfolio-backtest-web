import { describe, expect, it } from 'vitest'
import { assertionToJson, attestationToJson, bytesToB64url, b64urlToBytes, credentialFingerprint, toCreationOptions, toRequestOptions } from './webauthn'

const buf = (...n: number[]): ArrayBuffer => new Uint8Array(n).buffer

describe('base64url', () => {
  it('round-trips bytes without padding', () => {
    for (const bytes of [[], [0], [251, 255, 254], [1, 2, 3, 4, 5]]) {
      const text = bytesToB64url(new Uint8Array(bytes))
      expect(text).not.toMatch(/[=+/]/)
      expect([...b64urlToBytes(text)]).toEqual(bytes)
    }
    expect(bytesToB64url(new Uint8Array([251, 255, 254]))).toBe('-__-')
  })

  it('accepts padded input too', () => {
    expect([...b64urlToBytes('AQI=')]).toEqual([1, 2])
  })
})

describe('options from the gateway', () => {
  it('turns a login request into binary fields', () => {
    const out = toRequestOptions({
      publicKey: {
        challenge: 'AQID',
        timeout: 60000,
        rpId: 'pbl.example.ts.net',
        allowCredentials: [{ type: 'public-key', id: 'BAUG' }],
        userVerification: 'required',
      },
    })
    expect([...new Uint8Array(out.challenge as ArrayBuffer)]).toEqual([1, 2, 3])
    expect(out.rpId).toBe('pbl.example.ts.net')
    expect(out.userVerification).toBe('required')
    expect([...new Uint8Array(out.allowCredentials![0]!.id as ArrayBuffer)]).toEqual([4, 5, 6])
  })

  it('turns a registration request into binary fields, including the user id and exclusions', () => {
    const out = toCreationOptions({
      publicKey: {
        rp: { name: 'Portfolio Backtest Lab', id: 'pbl.example.ts.net' },
        user: { id: 'AQID', name: 'owner', displayName: 'Owner' },
        challenge: 'BAUG',
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        excludeCredentials: [{ type: 'public-key', id: 'BwgJ' }],
        authenticatorSelection: { userVerification: 'required' },
      },
    })
    expect([...new Uint8Array(out.user.id as ArrayBuffer)]).toEqual([1, 2, 3])
    expect([...new Uint8Array(out.challenge as ArrayBuffer)]).toEqual([4, 5, 6])
    expect([...new Uint8Array(out.excludeCredentials![0]!.id as ArrayBuffer)]).toEqual([7, 8, 9])
    expect(out.authenticatorSelection?.userVerification).toBe('required')
  })

  it('refuses a body that is not an options object', () => {
    expect(() => toRequestOptions(null)).toThrow()
    expect(() => toRequestOptions({})).toThrow()
    expect(() => toCreationOptions({ publicKey: { challenge: 5 } })).toThrow()
  })
})

describe('credentials to the gateway', () => {
  it('writes an assertion in the shape the gateway verifies', () => {
    const json = assertionToJson({
      id: 'abc',
      rawId: buf(1, 2),
      type: 'public-key',
      response: { authenticatorData: buf(3), clientDataJSON: buf(4), signature: buf(5), userHandle: null },
      getClientExtensionResults: () => ({}),
    })
    expect(json).toEqual({
      id: 'abc',
      rawId: 'AQI',
      type: 'public-key',
      response: { authenticatorData: 'Aw', clientDataJSON: 'BA', signature: 'BQ', userHandle: null },
      extensions: {},
    })
  })

  it('keeps a user handle when the authenticator gives one', () => {
    const json = assertionToJson({
      id: 'abc',
      rawId: buf(1),
      type: 'public-key',
      response: { authenticatorData: buf(3), clientDataJSON: buf(4), signature: buf(5), userHandle: buf(9) },
      getClientExtensionResults: () => ({}),
    })
    expect((json.response as { userHandle: string }).userHandle).toBe('CQ')
  })

  it('writes an attestation in the shape the gateway verifies', () => {
    const json = attestationToJson({
      id: 'abc',
      rawId: buf(1, 2),
      type: 'public-key',
      response: { attestationObject: buf(7), clientDataJSON: buf(8) },
      getClientExtensionResults: () => ({}),
    })
    expect(json).toEqual({
      id: 'abc',
      rawId: 'AQI',
      type: 'public-key',
      response: { attestationObject: 'Bw', clientDataJSON: 'CA' },
      extensions: {},
    })
  })
})

describe('the passkey fingerprint the Mac also shows (SEC2)', () => {
  it('matches the gateway on the same vectors (crates/pbl-gateway/src/session.rs)', async () => {
    expect(await credentialFingerprint('cred-1')).toBe('d9b9-0742-146d-c286')
    expect(await credentialFingerprint(bytesToB64url(Uint8Array.from({ length: 16 }, (_, i) => i + 1)))).toBe('9c6c-8a0e-30b9-ecba')
  })
})
