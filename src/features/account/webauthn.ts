// The browser side of the passkey ceremonies. The gateway (webauthn-rs) speaks the JSON form of WebAuthn with base64url
// for every binary field; the browser API wants buffers. These functions convert both ways and do nothing else.

export function bytesToB64url(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function b64urlToBytes(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=')
  const raw = atob(padded)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i)
  return out
}

// The short fingerprint the Mac shows before the owner approves a new passkey (SEC2): SHA-256 of the credential id as sent to
// the gateway (base64url), first 8 bytes, lowercase hex in groups of four. Computed here from what this device made, so a
// passkey someone else registered with the same code shows a different value on the Mac.
export async function credentialFingerprint(credentialId: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credentialId)))
  const hex = Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('')
  return [0, 4, 8, 12].map((i) => hex.slice(i, i + 4)).join('-')
}

const buffer = (text: string): ArrayBuffer => b64urlToBytes(text).buffer as ArrayBuffer
const encode = (data: ArrayBuffer): string => bytesToB64url(new Uint8Array(data))

type Json = Record<string, unknown>

function publicKeyOf(body: unknown): Json {
  const key = (body as { publicKey?: unknown } | null)?.publicKey
  if (typeof key !== 'object' || key === null) throw new Error('options-missing')
  return key as Json
}

function text(object: Json, name: string): string {
  const value = object[name]
  if (typeof value !== 'string') throw new Error(`options-${name}`)
  return value
}

interface Descriptor {
  type: PublicKeyCredentialType
  id: string
  transports?: AuthenticatorTransport[]
}

function descriptors(list: unknown): PublicKeyCredentialDescriptor[] | undefined {
  if (!Array.isArray(list)) return undefined
  return (list as Descriptor[]).map((d) => ({ type: d.type, id: buffer(d.id), ...(d.transports ? { transports: d.transports } : {}) }))
}

export function toRequestOptions(body: unknown): PublicKeyCredentialRequestOptions {
  const k = publicKeyOf(body)
  const allow = descriptors(k.allowCredentials)
  return {
    challenge: buffer(text(k, 'challenge')),
    ...(typeof k.timeout === 'number' ? { timeout: k.timeout } : {}),
    ...(typeof k.rpId === 'string' ? { rpId: k.rpId } : {}),
    ...(allow ? { allowCredentials: allow } : {}),
    ...(typeof k.userVerification === 'string' ? { userVerification: k.userVerification as UserVerificationRequirement } : {}),
  }
}

export function toCreationOptions(body: unknown): PublicKeyCredentialCreationOptions {
  const k = publicKeyOf(body)
  const user = k.user as Json | undefined
  const rp = k.rp as PublicKeyCredentialRpEntity | undefined
  if (!user || !rp) throw new Error('options-user')
  const exclude = descriptors(k.excludeCredentials)
  return {
    rp,
    user: { id: buffer(text(user, 'id')), name: text(user, 'name'), displayName: text(user, 'displayName') },
    challenge: buffer(text(k, 'challenge')),
    pubKeyCredParams: (k.pubKeyCredParams as PublicKeyCredentialParameters[] | undefined) ?? [],
    ...(typeof k.timeout === 'number' ? { timeout: k.timeout } : {}),
    ...(exclude ? { excludeCredentials: exclude } : {}),
    ...(k.authenticatorSelection ? { authenticatorSelection: k.authenticatorSelection as AuthenticatorSelectionCriteria } : {}),
    ...(typeof k.attestation === 'string' ? { attestation: k.attestation as AttestationConveyancePreference } : {}),
  }
}

/** The members of a credential the conversion reads; a real `PublicKeyCredential` has all of them. */
interface CredentialLike {
  id: string
  rawId: ArrayBuffer
  type: string
  response: object
  getClientExtensionResults(): unknown
}

export function assertionToJson(credential: CredentialLike): Json {
  const r = credential.response as { authenticatorData: ArrayBuffer; clientDataJSON: ArrayBuffer; signature: ArrayBuffer; userHandle: ArrayBuffer | null }
  return {
    id: credential.id,
    rawId: encode(credential.rawId),
    type: credential.type,
    response: {
      authenticatorData: encode(r.authenticatorData),
      clientDataJSON: encode(r.clientDataJSON),
      signature: encode(r.signature),
      userHandle: r.userHandle ? encode(r.userHandle) : null,
    },
    extensions: credential.getClientExtensionResults() ?? {},
  }
}

export function attestationToJson(credential: CredentialLike): Json {
  const r = credential.response as { attestationObject: ArrayBuffer; clientDataJSON: ArrayBuffer }
  return {
    id: credential.id,
    rawId: encode(credential.rawId),
    type: credential.type,
    response: { attestationObject: encode(r.attestationObject), clientDataJSON: encode(r.clientDataJSON) },
    extensions: credential.getClientExtensionResults() ?? {},
  }
}

export function passkeysSupported(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && typeof navigator.credentials?.get === 'function' && typeof PublicKeyCredential !== 'undefined'
}

/** The user dismissed or timed out the system sheet. */
export function isCancelled(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError')
}

export async function signWithPasskey(options: unknown): Promise<Json> {
  const credential = await navigator.credentials.get({ publicKey: toRequestOptions(options) })
  if (!credential) throw new DOMException('no credential', 'NotAllowedError')
  return assertionToJson(credential as unknown as CredentialLike)
}

export async function createPasskey(options: unknown): Promise<Json> {
  const credential = await navigator.credentials.create({ publicKey: toCreationOptions(options) })
  if (!credential) throw new DOMException('no credential', 'NotAllowedError')
  return attestationToJson(credential as unknown as CredentialLike)
}
