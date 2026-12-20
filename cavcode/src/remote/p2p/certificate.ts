// Device certificates and revocations (DIRECT.md §5.2): what the account API signs for this computer's p2p key, kept in
// a file only the user can read with the discovery key and the last revocation list, so local sessions keep working
// while the computer is offline until the certificate expires. The trust anchors are pinned here; the API's
// `authorities` are never trusted (only tests and the development host pass their own).
import { AccountSession } from "../../account/session"
import { Paths } from "../../paths"
import { readJson, removeFile, writeJson } from "../../util/json-file"
import type { Authority } from "./engine"

/** The certificate authorities CavCode trusts, pinned in the build (DIRECT.md §5.2 "Trust anchors"). */
export const pinnedAuthorities: readonly Authority[] = [
  { kid: "ca1", public_key: "BG46ZqI8a1XQtZyy5DHTMTAdogKoyMlXQfdNM_qOPH6Pxks_dFi2Gsp95_B17YIO8oIQtIvlXO7NiKHDrY98KDs" },
]

/** POST /v1/remote/certificate's answer. */
export interface IssuedCertificate {
  readonly certificate: string
  readonly expires_at: string
  readonly discovery_key: string
  readonly authorities?: readonly Authority[]
}

/** The two calls of §5.2, as the signed-in account (abstracted so tests can count and fail them). */
export interface CertificateApi {
  issue(proof: { public_key: string; role: string; proof: string }): Promise<IssuedCertificate>
  revocations(): Promise<readonly string[]>
}

export const accountCertificates: CertificateApi = {
  issue: (proof) => AccountSession.authorized<IssuedCertificate>("/v1/remote/certificate", { body: proof }),
  async revocations() {
    const answer = await AccountSession.authorized<{ revoked?: unknown }>("/v1/remote/revocations")
    return Array.isArray(answer?.revoked)
      ? answer.revoked.filter((sid): sid is string => typeof sid === "string").slice(0, 4096)
      : []
  },
}

export interface StoredCertificate {
  readonly v: 1
  /** The account session and the endpoint the certificate is for: another one makes it useless. */
  readonly session_id: string
  readonly endpoint_id: string
  readonly certificate: string
  /** Epoch milliseconds. */
  readonly expires_at: number
  readonly discovery_key: string
  /** The last revocation list fetched, kept for offline restarts. */
  readonly revoked: readonly string[]
}

export const CertificateStore = {
  /** The stored certificate for this session and endpoint, unexpired, if any. */
  read(sessionID: string, endpointID: string, now = Date.now()): StoredCertificate | undefined {
    const stored = readJson<StoredCertificate>(Paths.remoteCertificate)
    if (
      stored?.v !== 1 ||
      stored.session_id !== sessionID ||
      stored.endpoint_id !== endpointID ||
      typeof stored.certificate !== "string" ||
      typeof stored.discovery_key !== "string" ||
      typeof stored.expires_at !== "number" ||
      stored.expires_at <= now
    )
      return undefined
    return { ...stored, revoked: Array.isArray(stored.revoked) ? stored.revoked : [] }
  },
  write(stored: StoredCertificate) {
    writeJson(Paths.remoteCertificate, stored, 0o600)
  },
  forget() {
    removeFile(Paths.remoteCertificate)
  },
}
