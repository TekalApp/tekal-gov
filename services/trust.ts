import { configureVerifier } from "../packages/checks/index.ts"

let configured: {pem:string, ready:Promise<void>} | undefined

// One checks singleton per isolate. Never rotate its key underneath in-flight checks.
export function ensureVerifier(value:string) {
  const pem=value?.trim()
  if (!pem) throw Error("Missing verifier")
  if (configured) {
    if (configured.pem!==pem) throw Error("Verifier changed")
    return configured.ready
  }
  const match=/^-----BEGIN PUBLIC KEY-----\s+([A-Za-z0-9+/=\s]+)\s+-----END PUBLIC KEY-----$/.exec(pem)
  if (!match) throw Error("Expected SPKI")
  const der=Uint8Array.from(atob(match[1]),c=>c.charCodeAt(0))
  const ready=crypto.subtle.importKey("spki",der,"Ed25519",false,["verify"]).then(configureVerifier)
  configured={pem,ready}
  return ready
}
