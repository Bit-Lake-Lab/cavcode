# CavCode remote API (`cavcode-remote/1`)

**Status: draft.** This is written against opencode v2.6.4, the CavCode 0.1
base. The upstream source references are listed in section 12.

This document is for the CavChat app's "CavCode" section on desktop and
mobile. It explains how a client drives a running CavCode host through the
relay.

- The relay, the key exchange and the encryption are defined in
  `cavchat-cloud/docs/CAVCODE.md` §4, called "the contract" below.
- This document defines what travels _inside_ the encrypted channel:
  1. the tunnel messages,
  2. the routes the host answers,
  3. their payloads,
  4. the events,
  5. the rules for reconnecting.

The routes are the CavCode server's own HTTP API, the one the CavCode TUI
uses. The host forwards an allowlist of them. Everything else is refused.

---

## 1. Overview

```
app ──wss──▶ relay /v1/remote/hosts/{id}/connect      (hello / opened, data frames)
                │  (same account, frames forwarded, nothing stored)
host ◀──wss── relay /v1/remote/host                    (register / open / close, data frames)
   │
   └─▶ CavCode background service, loopback API (/api/*), Basic auth added by the host
```

**What the host does:**

- It runs inside the CavCode background service, the process the TUI
  starts and shares.
- The user turns it on with `/remote` in the TUI or `cavcode remote on`.
- The host appears in `GET /v1/remote/hosts` only while it is on and
  connected.

**What the client never sees or sends:**

- the host's server password, and
- any `Authorization` header for the API.

**How sessions are scoped:**

- One host serves every project on that machine.
- Sessions belong to projects (directories).

---

## 2. Channel setup (recap of the contract)

Keys and payloads on the relay are **unpadded base64url**.

1. `GET /v1/remote/hosts` (with the account's ID token and `X-CavChat-Session`) → pick a host.
2. Open the client WebSocket `GET /v1/remote/hosts/{id}/connect` with the same headers. Within 10 s send
   `{"type":"hello","public_key":"<b64url of the 65-byte uncompressed P-256 point>"}` (one fresh key pair per
   connection) and wait for `{"type":"opened","channel":"ch_…"}`.
3. Derive the keys:
   ```
   secret = ECDH(client_priv, host_pub)                  // the 32-byte x-coordinate (WebCrypto deriveBits(…, 256), Java KeyAgreement)
   okm    = HKDF-SHA256(ikm = secret,
                        salt = host_pub || client_pub,   // the raw 65-byte points, host first
                        info = "cavcode-remote/1", L = 64)
   key_c2h = okm[0..32], key_h2c = okm[32..64]
   ```
   `host_pub` comes from the `hosts` list.
4. Every message is `{"type":"data","payload":"<b64url(ciphertext || 16-byte tag)>"}` (the client may omit
   `channel`; the relay always includes it). AES-256-GCM **without additional data**, nonce =
   `00 00 00 00 || counter` (8-byte big-endian), one counter per direction starting at 0, never sent. A frame that does
   not open with the next counter ends the channel: the host sends `{"type":"close","channel":…}` (the client then
   gets close code `4410`); reconnect from step 2.
5. The relay sends `{"type":"ping"}` every 25 s; answer `{"type":"pong"}`. A socket silent for 75 s is closed. Either
   side may also send `ping`.
6. Close codes from the relay: `4400` message not allowed, `4401` the CavChat session ended (sign in again), `4404`
   the host left, `4408` no `hello` within 10 s / silent / too slow to receive, `4410` the host closed the channel,
   `1001` the relay restarts (reconnect), `1009` a message over 1 MiB.

7. **Key fingerprint.** `cavcode remote status` and the CavCode interface show the host key's fingerprint. Show the same
   one next to the host, so the user can compare them:
   ```
   fingerprint = lowercase hex of SHA-256(host_pub)[0..8], in groups of 4 joined by " "   // e.g. 4a5a e34d b667 0769
   ```
   `host_pub` is the raw 65-byte point, the same bytes as in the salt. The host keeps its key pair between
   connections, so the fingerprint of a computer does not change until CavCode's state is deleted.

Test vectors for steps 3 and 4 (keys, secret, salt, okm, both keys, two frames each way):
`cavchat-cloud/docs/cavcode-remote-vectors.json`. CavCode's host is tested against the same file.

---

## 3. Tunnel messages

The plaintext of every data frame is one UTF-8 JSON object with a `t` field.

### 3.1 Kinds

| `t`      | Direction     | Fields                                    | Meaning                                                                                                                   |
| -------- | ------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `req`    | client → host | `id`, `method`, `path`, `query?`, `body?` | One HTTP request                                                                                                          |
| `res`    | host → client | `id`, `status`, `body`                    | Its response. Also sent for a `sub` that could not be opened.                                                             |
| `sub`    | client → host | `id`, `path`, `query?`                    | Opens an event stream (SSE route)                                                                                         |
| `evt`    | host → client | `id`, `data`                              | One event of stream `id`                                                                                                  |
| `end`    | host → client | `id`, `reason?`                           | Stream `id` ended (`"unsub"`, `"closed"`, `"error"`). After `"closed"` or `"error"`, re-subscribe and resync (section 8). |
| `unsub`  | client → host | `id`                                      | Closes stream `id`                                                                                                        |
| `frag`   | both          | `more`, `data`                            | A fragment of a larger message (3.3)                                                                                      |
| `path.*` | both          | `v`, …                                    | Direct paths: negotiation, switching, keepalive and resume (3.6). Unknown `path.*` kinds are ignored.                     |

**Field rules:**

- **`id`** is a positive integer chosen by the client. It is unique among the
  requests and streams that are still open on this channel. The host echoes
  it.
- **`path`** is the route path with path parameters filled in, for example
  `/api/session/ses_01J…/message`. It has no query string.
- **`query`** is a flat object. Each value is a string or an array of
  strings, and arrays become repeated keys.
  - For a location-scoped route, use the literal key `location[directory]`:
    `{"location[directory]":"/Users/ana/code/app","types":["session.text.delta"]}`.
- **`body`** is any JSON value, or `null`. It is sent as `application/json`.
- **`res.body`** depends on the response:
  - the parsed JSON when the route returns JSON;
  - `null` for `204`;
  - a string otherwise.

The host never sends a `res` for an `unsub`.

### 3.2 Examples

```json
{"t":"req","id":1,"method":"GET","path":"/api/session","query":{"limit":"50","parentID":"null","archived":"false"},"body":null}
{"t":"res","id":1,"status":200,"body":{"data":[…],"cursor":{"next":"…"}}}

{"t":"sub","id":2,"path":"/api/event"}
{"t":"evt","id":2,"data":{"id":"evt_…","type":"server.connected","data":{"stream":"…"}}}
{"t":"evt","id":2,"data":{"id":"evt_…","type":"session.text.delta","created":1766100000000,"data":{"sessionID":"ses_…","assistantMessageID":"msg_…","ordinal":0,"delta":"Hel"}}}
{"t":"unsub","id":2}
{"t":"end","id":2,"reason":"unsub"}
```

### 3.3 Fragmentation (needed by the relay's 1 MiB limit)

- A sender splits any message whose JSON text is longer than **512 KiB** (UTF-8 bytes). The relay takes at most
  1,048,448 payload characters; an encrypted 512 KiB slice is about 700,000.
  This applies to the host and the client alike.
- It splits the text into consecutive slices and sends each slice as
  `{"t":"frag","more":true,"data":"<slice>"}`. The last slice has
  `"more":false`.
- The receiver concatenates the `data` strings and parses the result as one
  message.
- Fragments of one message are sent **contiguously**. Nothing else is
  interleaved, so reassembly needs no IDs. (The host hands all the fragments
  of a message to its send queue as one unit.)
- A message over the size limit is refused with `res` 413 for its `id` (the
  host reads it from the first fragment, so put `t` and `id` first); the rest
  of its fragments are skipped.
- Slices are cut on code-point boundaries, never inside a UTF-16 surrogate
  pair.

### 3.4 Limits and timeouts (host side)

| Limit                          | Value                                     |
| ------------------------------ | ----------------------------------------- |
| Requests in flight per channel | 16 (more get `res` 429)                   |
| Open streams per channel       | 4 (more get `res` 429)                    |
| Reassembled message size       | 16 MiB (more gets `res` 413)              |
| Request timeout                | 60 s (then `res` 504). Streams have none. |
| `limit` query on list routes   | clamped to 100                            |

**Event coalescing.** The host may merge consecutive `*.delta` events of the
same part that fall within 100 ms into one event, with the deltas
concatenated. A client must treat a delta as "append this text", whatever its
length.

### 3.5 Tunnel-level errors (`res.status` with a body from the host itself)

All of these use the body shape `{"_tag":"…","message":"…"}`, the same shape
as API errors.

| Status | `_tag`                 | When                                                                           |
| ------ | ---------------------- | ------------------------------------------------------------------------------ |
| 400    | `InvalidRequestError`  | The tunnel message is malformed: missing `id`, bad `path`, `query` is not flat |
| 403    | `ForbiddenError`       | The route is not in the allowlist, or a field is not allowed (section 5)       |
| 413    | `PayloadTooLargeError` | Over 16 MiB, or prompt files over 10 MiB in total                              |
| 429    | `TooManyRequestsError` | Over the in-flight or stream limits                                            |
| 502    | `HostError`            | The host could not reach its own service, also while it starts or stops        |
| 504    | `TimeoutError`         | No answer within 60 s                                                          |

### 3.6 Direct paths (`cavcode-path/1`)

The keys, frames and rules are in `cavchat-cloud/docs/DIRECT.md` §3; its
test vectors are copied in `cavcode/test/fixtures/direct-vectors.json`. This
section says what the host does. A client that never sends `path.hello`
stays on the relay exactly as before.

**Relay features.** `registered` and `opened` may carry `features` (an array
of strings) and `iroh_relays`. The host sends `{"type":"path","channel","path"}`
reports (`relay`, `lan`, `iroh`) only when the relay lists `path-report`,
at most one a second per channel, with the path the host writes on.

**Messages.** All carry `"v":1`; a message of another version is ignored.

| `t`              | Direction     | Fields                                          | Host behaviour                                                                                                                                             |
| ---------------- | ------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path.hello`     | client → host | `paths` (`lan`, `iroh`), `iroh?`                | Always answered at once with `path.offer` (an offer or a refusal), on the path the host writes on. `iroh` is `{endpoint_id}`, the client's engine (3.6.5). |
| `path.offer`     | host → client | `offer`, `secret`, `expires_in`, `lan`, `iroh?` | `lan`: up to 8 `{host, port}`, IP addresses only (3.6.1); `iroh`: `{endpoint_id, relay_url, direct_addrs}` (3.6.5).                                        |
| `path.offer`     | host → client | `refused`                                       | `disabled` (direct off), `unavailable` (no path asked that the host can offer, no address, or the relay is gone), `busy` (4 open).                         |
| `path.switch`    | both          | `path` (`relay`, `lan`, `iroh`), `conn?`        | The sender's last message on its current path in that direction (3.6.2).                                                                                   |
| `path.lost`      | both          | `conn`, `reason`                                | Always on the relay, read at once, never held for ordering (3.6.3).                                                                                        |
| `path.resume`    | client → host | `offer`, `proof`                                | Only as the first message of a new channel (3.6.4).                                                                                                        |
| `path.resumed`   | host → client | `ok`                                            | The answer to `path.resume`; read at once, like `path.lost`.                                                                                               |
| `path.auth`      | both          | `role` (`client`, `host`)                       | Frame 0 of a direct connection in each direction.                                                                                                          |
| `path.ping/pong` | both          | none                                            | Keepalive on a direct connection (3.6.3).                                                                                                                  |

#### 3.6.1 Connecting

- The host starts its LAN listener with the first offer, on a random TCP port,
  listening only on the addresses the offer lists (never on every address),
  and stops it, closing the handshakes still running, as soon as no offer is
  open; so each offer carries the current port. Established connections
  outlive the listener.
- `lan` lists the host's addresses on interfaces with an IPv4 private,
  `100.64/10` or `169.254/16` address, or an IPv6 ULA, never host names, at
  most 8: the default-route interface first, link-local last. Interfaces of
  containers and virtual machines (Docker, libvirt, VMware, VirtualBox,
  Parallels, Hyper-V, macOS `bridge100`+) are skipped. Loopback (and
  `10.0.2.2` for the Android emulator) only on development hosts (below).
- An offer is single use and expires 60 s after it is sent; a channel has at
  most 4 open. The first connection that proves it wins; any other
  connection with the same offer is closed.
- The listener takes only private, loopback, link-local, `100.64/10` and ULA
  sources, at most 16 connections in handshake at once and 4 from one source
  (an IPv4 address or an IPv6 /64), 5 s to send the 37-byte preamble
  (`CVP1`, `0x01`, offer, conn) and frame 0. A wrong preamble, an unknown or
  expired offer, a frame 0 that does not open, the deadline, or a close
  before naming an open offer closes the socket without an answer; 10 such
  failures from one source in a minute refuse that source for a minute.
- After frame 0 the host writes its own `path.auth` as frame 0 of its
  direction and then `path.switch {path:"lan", conn}` as its last message on
  the relay: from then on it writes on the connection.

#### 3.6.2 Order and switching

- Each direction switches on its own, make-before-break: a side writes
  `path.switch` as the last message on the old path and everything after it
  on the new one. The reader delivers in order: what arrives on the new path
  before the old path's `path.switch` waits (up to 16 MiB per path; beyond
  that the connection is dropped as lost).
- When the client writes `path.switch {path:"relay"}` on the connection (a
  planned move back), the host follows: it writes its own switch to the relay
  on the connection and, having switched second, closes it. Turning direct
  connections off on the computer starts the same from the host's side; a
  client that has not switched back within 10 s has lost the connection
  (3.6.3, reason `timeout`).
- A connection that closes once a switch away from it is under way (the host
  has handed its `path.switch` to it, or has read the client's and is moving
  its own direction too) ends that planned switch: it is not a loss, no
  `path.lost` is sent and streams go on. A client may close the connection as
  soon as it reads the host's switch, even before writing its own; it then
  writes on the relay.
- A `path.switch` naming a `conn` the host does not have is answered on the
  relay with `path.lost {conn, reason:"not connected"}`, and both sides go
  back to the relay as after a loss. A switch naming a connection the host
  already reported lost is not answered again.

#### 3.6.3 Loss

- The host sends `path.ping` after 15 s without writing on a connection,
  answers `path.ping` with `path.pong`, and treats 45 s without receiving
  anything, a close, a frame that does not open or a peer that does not read
  (32 MiB queued) as a loss.
- On a loss the host writes `path.lost {conn, reason}` on the relay before
  anything else, then writes on the relay. Every open stream ends **without**
  an `end` message and the fragment buffer is cleared; requests in flight
  still get their `res`. The client re-subscribes and resyncs (section 8).
- A `path.lost` from the client moves the host back to the relay the same
  way, without answering with its own. Either side acts on `path.lost` as soon
  as it arrives on the relay, even while it reads the direct connection: it
  is outside the switch order.

#### 3.6.4 Relay drop and resume

- If the host's relay socket closes (any code but `4401`) while it writes on
  a direct connection, the session stays alive for 10 minutes, served on the
  connection, which is then read even if the client's switch never arrived.
  Offers are refused `unavailable` meanwhile. `4401` ends everything.
- A relay `close` of a channel always ends its session and connection: a
  client whose own relay socket failed cannot resume and gets
  `path.resumed {ok:false}`.
- The client resumes by opening a new channel and sending `path.resume` with
  `offer` and `proof` as its first message (`proof` per DIRECT.md §3.8, over
  the new channel id). The host answers at once: it checks the proof in
  constant time against the detached session that holds a connection from
  that offer and the same device id; on success it sends
  `path.resumed {ok:true}` on the new channel and both directions stay on the
  connection, with streams and requests intact (no resync needed). Otherwise
  `{ok:false}` and the new channel is an ordinary one.

#### 3.6.5 The `iroh` path

The host runs the p2p engine (`cavchat-p2p`, shipped next to `cavcode`,
driven over stdin/stdout as in `cavchat-p2p/docs/ENGINE_API.md`) while remote
access is on and direct connections are on and the relay lists `iroh`, or
while local sessions are on (3.7). A release runs only the engine next to it,
and only if its SHA-256 is the one `p2p.json` pins for the platform; it
starts it with a minimal environment (PATH, HOME, the temporary folder, the
locale and `CCP_LOG`; no `DYLD_*` or `LD_*`).

- **Relays.** Only the `iroh` path needs iroh relays. While it is wanted the
  host hands the engine the relay's `iroh_relays` (at most 8 `https://` URLs
  without credentials; anything else in the list is dropped), or lets it use
  iroh's own when there are none; with local sessions alone the engine starts
  with no relays, and it restarts when that changes while it is idle. An
  engine that refuses the relays starts again without them for as long as the
  relay lists the same ones.
- **Device key.** The engine's secret key is the computer's device identity:
  it is kept in the state directory (`remote-identity.json`, mode 0600, tied
  to the account session), never logged, and forgotten on sign-out. Only a
  stored key that is not 32 bytes of base64 is replaced; an engine that
  refuses to start never costs the key.
- **Restarts.** An engine that exits starts again after 5 s, doubling up to
  5 minutes while it keeps exiting (logged once); one that ran a minute
  starts from 5 s again.

- A `path.hello` whose `paths` list `iroh` and that carries the client's
  `iroh.endpoint_id` (64 lowercase hex digits) gets `iroh` in the offer: the
  engine's endpoint id, its relay URL and up to 8 direct addresses (no IPv6
  link-local, and none of container or virtual machine interfaces, as on
  `lan`: WSL and Hyper-V's `vEthernet`, Docker, …). At the same time the host
  tells the engine to let that
  endpoint in with that offer, for the offer's lifetime and on that channel.
  A hello without an endpoint id gets no `iroh`.
- The engine refuses any other endpoint before the host sees a byte. On a
  stream it lets in, the host reads the same 37-byte preamble as on `lan`
  but with type `0x03`, and frame 0 under the `iroh` keys; it also checks
  that the stream comes from the endpoint the client announced and that the
  engine admitted it for that offer. The rest (single use, 5 s, the host's
  `path.auth`, siblings closed) is as in 3.6.1, and the engine's allowlist
  entry is removed as soon as the offer is used or expires, or its channel
  closes. When the relay closes the channel, the `iroh` connections it
  admitted close at once too (`disallow` with `close_open`); when only the
  relay socket drops they stay, for the grace of 3.6.4.
- **Only direct.** An `iroh` connection carries the session only while its
  route is direct: until then the host does not switch to it, and one that is
  not direct within 10 s is closed (the session stays on the relay). If the
  route of a connection in use goes through an iroh relay for 10 s, the host
  switches back to the relay with a planned switch (3.6.2); a detached
  session (3.6.4) has no relay to go back to and ends. A route that comes
  back within 10 s changes nothing.
- The status and the path report say `iroh`; `cavcode remote status` names it
  `direct · this network` when the engine reports a private network and
  `direct · internet` otherwise.
- QUIC close codes the host uses on engine streams: 0 normal, 1 not allowed,
  2 certificate, 5 shutdown, 6 limit, 7 timeout (DIRECT.md §4). A stream that
  receives more than 2 MiB before the host reads it closes with 6; a write
  the engine answers with `BUSY` is sent again 50 ms later.

**Development hosts.** A production host offers only its own addresses and
reads no override. `cavcode/script/dev-remote-host.ts` passes fixed ones to
the host it runs: `--advertise` (IP addresses in the ranges above or
loopback; an address of the computer is listened on itself, any other, such
as the Android emulator's `10.0.2.2`, on `127.0.0.1`) and `--direct-port`.
With `--engine [<path>]` it also runs the real engine (`--engine-port`,
`--iroh-relays`, `--no-local`), and the fake account API signs certificates
with the contract's test authority, which the host trusts instead of the
production one; its line on stdout then carries the engine's `version`, the
path endpoint's `endpoint_id` and UDP `port`, the current `local_endpoints`
(`[{endpoint_id, port, epoch, accepting}]`, current first) and that
`authority`, and stderr logs `[host] local endpoint …` each time the local
endpoint rotates and the engine's connection counters as they change.
`CAVCODE_P2P_BIN` points the tests and the dev host at a locally built
engine; a release binary ignores it.

### 3.7 Local sessions (`cavcode/local/1`)

Defined in DIRECT.md §5. An app of the same account on the same network uses
the computer without the relay: no channel, no relay socket, just the
engine. They are on by default and follow `remote on --local | --no-local`
(`CAVCODE_REMOTE_LOCAL=0` forces them off). They need engine 0.2.0 or later:
with an older one the host runs only the `iroh` path and never advertises
(0.1.0 and 0.2.0 peers cannot hold local sessions together). The engine runs
them on its own local endpoints, a new key and UDP port every hour, never on
the path endpoint or the device key; the app dials the endpoint id and
private addresses of the record it found.

- **Certificate.** While online, the host asks its engine for a proof
  (`cert_proof` with the account session id), sends it to
  `POST /v1/remote/certificate`, keeps the answer in the state directory
  (`remote-certificate.json`, mode 0600, tied to the session and the
  engine's endpoint) and hands it to the engine with the pinned production
  authorities. The certificate is stored only once the engine has taken it,
  with the expiry the engine read from it. It renews it when less than 3 days
  are left, at start and every 24 h while online; failed requests wait 2
  minutes, doubling up to 6 hours, never less than the API's `Retry-After`
  (429, 503) and never twice within a minute, also across reconnections. A
  renewal the engine refuses leaves the previous certificate in force while
  more than a day of it is left (and tries again later); with less, local
  sessions stop at once until a certificate is accepted. It forgets the
  certificate on sign-out, on `4401` and when the engine refuses a stored
  one. A stored certificate keeps local sessions working while offline.
- **Revocations.** Every 10 minutes while online, and while the engine holds
  a certificate, the host fetches `GET /v1/remote/revocations` and hands the
  list to the engine, which closes the local sessions of revoked account
  sessions (close code 3) and refuses new ones. The list is kept with the
  certificate.
- **Discovery.** With a valid certificate the engine advertises the computer
  on DNS-SD with its name and device id, readable only by devices of the
  account. Local sessions off clear the engine's certificate (and so the
  advertisement and every local session); the stored file stays.
- **Session.** The engine verifies the peer's certificate (same account,
  role `client`, not expired, not revoked, bound to the connection) before
  the host sees the stream; the host checks the account and role again from
  the stream's `peer` and closes with code 2 on a mismatch. The stream's
  endpoint id is a key the app makes for each epoch: identity comes only from
  `peer`.
  Messages are a u32 big-endian length and JSON, at most 1 MiB each. The host
  sends `path.info {name, app_version, device_id}` first; the client must
  send its own `path.info {name, platform?}` as its first message within 5 s
  (otherwise close code 7, or 1 for anything else first). Then the tunnel
  runs as on a channel (section 3, same allowlist and limits), with
  `path.ping`/`path.pong` after 15 s idle and 45 s of silence as a loss.
- Local sessions count with the relay's devices toward 8 per host: a local
  session that would be the ninth device is refused with close code 6. They show in the status with path `local`
  (`local · without the relay`) and the device id from the certificate.

---

## 4. API conventions

- **Format.** JSON everywhere.
  - Timestamps are **epoch milliseconds**.
  - Success is `200`, or `204` with no body.
- **IDs** are strings with a prefix and 26 time-sortable characters. The
  prefixes are `ses_` (session), `msg_` (message or inbox item), `evt_`,
  `per_` (permission), `frm_` (form) and `wrk_`.
  - Sessions sort newest first.
  - Messages and events sort oldest first.
- **Errors** are `{"_tag":"<Name>", …}` with the status of the class
  (section 10).
- **Location scoping.** This is the directory a request applies to.
  - Location-scoped routes (agents, models, pending permissions and forms,
    `location`) take `query["location[directory]"]` as an absolute path.
    **Always send it.** Without it the service falls back to its own working
    directory, which is the user's home.
  - Session routes (`/api/session/{id}/…`) find the directory from the
    session. They need no location.
  - `POST /api/session` takes the directory in the **body**:
    `location.directory`.
- **Header names** keep upstream spelling, for example
  `X-OpenCode-Capabilities`. Leave that header out: files and images then
  come back inline as base64.

---

## 5. Routes the host answers (allowlist)

The host answers exactly these routes. Anything else gets `403`.

### 5.1 Host and projects

| Method and path     | Input                        | Output                                                                                                   |
| ------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| `GET /api/info`     | —                            | `{version, pid, hostname?, urls, paths:{tmp}, capabilities?}`. `version` is the CavCode version.         |
| `GET /api/project`  | `archived?: "true"\|"false"` | **A bare array** of `Project`, most recently active first                                                |
| `GET /api/location` | `location[directory]`        | `{directory, project:{id, directory, canonical}}`. `404 LocationNotFoundError` if the directory is gone. |

Use `Project.canonical` as the directory of a project. To start in a new
directory, open it once in the CavCode TUI on that machine. Remote clients
cannot browse the host's disk.

### 5.2 Sessions

| Method and path                | Input                                                                                                                                                                                      | Output                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/session`             | `limit?` (default 50), `order?` (`desc` default), `search?` (title; `%` and `_` wildcards), `parentID?` (`"null"` = root sessions only), `archived?`, `directory?` (exact path), `cursor?` | `{data: SessionInfo[], cursor:{previous?, next?}}`. A cursor carries its filters, so send only `cursor` and `limit` when paging. |
| `GET /api/session/active`      | —                                                                                                                                                                                          | `{data: {[sessionID]: {type:"running"}}}`. Idle sessions are absent.                                                             |
| `POST /api/session`            | `{location:{directory}, title?, agent?, model?: ModelRef, id?}`                                                                                                                            | `{data: SessionInfo}`. Creating is idempotent on `id`.                                                                           |
| `GET /api/session/{id}`        | —                                                                                                                                                                                          | `{data: SessionInfo}`                                                                                                            |
| `PATCH /api/session/{id}`      | `{title?, archived?}`. `title:""` asks the model for a new title.                                                                                                                          | `204`                                                                                                                            |
| `POST /api/session/{id}/agent` | `{agent}`                                                                                                                                                                                  | `204`                                                                                                                            |
| `POST /api/session/{id}/model` | `{model: ModelRef}`                                                                                                                                                                        | `204`                                                                                                                            |
| `GET /api/session/{id}/diff`   | `from?`, `to?` (user message ids), `context?`                                                                                                                                              | `{data: FileDiff[]}`                                                                                                             |

What the host enforces on these routes:

- **`POST /api/session`.**
  - `location.directory` must be a known project's `canonical`, or lie
    inside one. Otherwise the host answers `403`.
  - `parentID`, `permissions` and `metadata` are refused with `403`.
- **`PATCH /api/session/{id}`.** `permissions` and `metadata` are refused
  with `403`.
- **Deleting sessions** is not available remotely. Archive them instead.

### 5.3 Messages

| Method and path                             | Input                                                                                                     | Output                                                                                                            |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `GET /api/session/{id}/message`             | `limit?` (1–100, default 50), `order?` (`desc` default; do not combine with `cursor`), `cursor?`, `type?` | `{data: Message[], cursor:{previous?, next?}}`                                                                    |
| `GET /api/session/{id}/message/{messageID}` | —                                                                                                         | `{data: Message}`                                                                                                 |
| `GET /api/session/{id}/inbox`               | —                                                                                                         | `{data: InboxItem[]}`. These are queued prompts that are not delivered yet. They are **not** in the message list. |
| `DELETE /api/session/{id}/inbox/{inboxID}`  | —                                                                                                         | `204`. Cancels a queued prompt.                                                                                   |

To show a conversation, read the newest page (`order=desc&limit=50`) and
reverse it for display. Load older messages with `cursor.next`.

### 5.4 Prompting

| Method and path                    | Input                                         | Output                                                                                  |
| ---------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------- |
| `POST /api/session/{id}/prompt`    | `PromptInput` (below)                         | `{data: InboxUser}`. It returns once the prompt is queued, not when the agent finishes. |
| `POST /api/session/{id}/interrupt` | query `resume?` (`"true"` = keep queued work) | `{interrupted: boolean}`                                                                |

```ts
type PromptInput = {
  id?: string // "msg_…" you generate; resending the same id returns the original (idempotent)
  text: string
  files?: {
    uri: string // only data: URIs remotely (data:<mime>;base64,…), ≤ 10 MiB in total
    name?: string
    description?: string
    mention?: Mention
  }[]
  agents?: { name: string; mention?: Mention }[] // @-mentions; does not change the session agent
  delivery?: "steer" | "queue" // default "steer": delivered at the next step; "queue": after the turn
}
type InboxUser = {
  id: string
  sessionID: string
  time: { created: number }
  type: "user"
  payload: { text: string; files?: PromptFile[]; agents?: unknown[] }
  delivery: "steer" | "queue"
}
```

**Order of calls.** The prompt body has no `agent` or `model` field.

1. To change either one, first call `POST …/agent` and/or `POST …/model`.
2. Then send the prompt.

An unchanged selection is a no-op. A new session takes `agent` and `model`
directly in `POST /api/session`.

**What happens next:**

- The queued item becomes a `user` message with **the same id**. The
  `session.inbox.delivered` event says when.
- Progress arrives as events (section 7).

**What the host enforces:**

- `files[].uri` must be a `data:` URI. Anything else is refused with `403`,
  because `file:` URIs would read the host's disk.
- `skills`, `metadata` and `resume` are refused with `403`.

**Prompt errors:**

- `409 ConflictError`: the id was reused, or the session is closed.
- `404 SessionNotFoundError`.
- `400 InvalidRequestError`: bad files.

**Interrupt.** A user stop shows up as `session.execution.interrupted` with
`reason:"user"`. Subagent sessions are separate sessions: interrupt them
individually (their `parentID` is the session).

### 5.5 Permission requests

| Method and path                                       | Input                                                      | Output                                                                                    |
| ----------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `GET /api/session/{id}/permission`                    | —                                                          | `{data: PermissionRequest[]}`, the pending requests of that session                       |
| `GET /api/permission/request`                         | `location[directory]`                                      | `{location:{directory}, data: PermissionRequest[]}`, everything pending in that directory |
| `POST /api/session/{id}/permission/{requestID}/reply` | `{decision: "once"\|"always"\|"reject", message?: string}` | `204`                                                                                     |

**What each decision does:**

- **`reject`.**
  - With a `message`, the message is passed to the model as feedback.
  - Without one, the request is simply declined.
  - Either way, every other pending request from the same assistant message
    is also rejected.
- **`always`.** Saves the request's `save` patterns for the project.
  - Other pending requests that the new rule now allows are approved too.
  - Each of those emits `permission.replied` with `reply:"always"`.

**Errors:** `404 PermissionNotFoundError` if the request is unknown, already
answered, or belongs to another session.

**How to show a request.** The TUI renders these `action` values specially:
`edit`, `external_directory`, `shell`, `subagent` and `task`.

- `resources` holds the paths or commands.
- `metadata` holds details, such as a diff for edits.
- `source.messageID` and `source.id` link the request to the tool call in
  the conversation.

### 5.6 Questions (forms)

The agent's `question` tool creates a **form** with
`metadata.kind === "question"`.

| Method and path                              | Input                                                             | Output                                                                                         |
| -------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `GET /api/session/{id}/form`                 | —                                                                 | `{data: FormInfo[]}`, the pending forms                                                        |
| `GET /api/form`                              | `location[directory]`                                             | `{location:{directory}, data: FormInfo[]}`                                                     |
| `GET /api/session/{id}/form/{formID}`        | —                                                                 | `{data: FormDetail}`                                                                           |
| `POST /api/session/{id}/form/{formID}/reply` | `{answer: {[fieldKey]: string \| number \| boolean \| string[]}}` | `204`                                                                                          |
| `DELETE /api/session/{id}/form/{formID}`     | query `message?`                                                  | `204`. Dismisses the form. With a `message`, the model receives it as the tool's failure text. |

**Question forms:**

- There is one field per question, with keys `q0`, `q1`, ….
- `title` is the short header and `description` is the question.
- `type` is `"string"`, or `"multiselect"` when several answers are allowed.
- `options` holds the choices, as `{value, label, description}`.
- `custom: true` means free text is allowed.
- Answer with the option's `value` (its label), the free text, or an array
  for a multiselect.

**Errors:**

- `404 FormNotFoundError`.
- `409 FormAlreadySettledError`.
- `400 FormInvalidAnswerError`.

### 5.7 Agents and models

| Method and path          | Input                 | Output                                                                                                                                  |
| ------------------------ | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/agent`         | `location[directory]` | `{location, data: AgentInfo[]}`. The default agent is first. To offer a choice, show the agents where `mode !== "subagent" && !hidden`. |
| `GET /api/model`         | `location[directory]` | `{location, data: ModelInfo[]}`. In CavCode these are the models installed on the host.                                                 |
| `GET /api/model/default` | `location[directory]` | `{location, data?: ModelInfo}`. `data` is absent when there is no default.                                                              |

Build a `ModelRef` as `{providerID: m.providerID, id: m.id}`. In CavCode,
`providerID` is always `"cavs"`. Use `id`, not `modelID`. The host fills in
`"cavs"` when a `ModelRef` in a tunnelled request has no `providerID` (the
service itself requires it).

### 5.8 Event streams (`sub` only)

| Path                                 | Query                                     | Stream                                                                                                                                                                           |
| ------------------------------------ | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/event`                         | `types?` (array; omit for all types)      | The global stream: every project and session on the host                                                                                                                         |
| `/api/experimental/session/{id}/log` | `after?` (durable seq), `follow?: "true"` | The **durable** events of one session after `after`, then live durable events. Deltas are not included. Ends with `{type:"log.synced", aggregateID, seq?}` before the live part. |

The first event on `/api/event` is always `server.connected`. On receiving it,
resync (section 8).

Suggested `types` for a session screen:

```
session.created, session.renamed, session.archived, session.deleted,
session.agent.selected, session.model.selected, session.usage.updated,
session.execution.started, session.execution.succeeded, session.execution.failed, session.execution.interrupted,
session.inbox.enqueued, session.inbox.delivered, session.inbox.cancelled,
session.step.started, session.step.ended, session.step.failed,
session.text.started, session.text.delta, session.text.ended,
session.reasoning.started, session.reasoning.delta, session.reasoning.ended,
session.tool.input.started, session.tool.input.delta, session.tool.input.ended,
session.tool.called, session.tool.progress, session.tool.success, session.tool.failed,
session.retry.scheduled, session.compaction.started, session.compaction.ended, session.compaction.failed,
session.revert.committed,
permission.asked, permission.replied, form.created, form.replied, form.cancelled,
model.updated, agent.updated, project.updated
```

### 5.9 Not available remotely

The host refuses these with `403`:

- shell commands (`/api/session/{id}/shell`) and PTYs;
- file reads and writes, and directory listing;
- slash commands (`/api/session/{id}/command`), compaction, fork, move, and
  revert;
- deleting sessions;
- config, providers, integrations and credentials;
- pairing;
- plugin RPC;
- model downloads.

Some of these may be added later. Each addition will bump this document.

---

## 6. Data types

```ts
type ModelRef = { id: string; providerID: string; variant?: string }
type TokenUsage = { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
type Mention = { start: number; end: number; text: string }
type SessionError = { type: string; message: string; status?: number; retryAfterMs?: number }

type Project = {
  id: string
  canonical: string
  vcs?: string
  name?: string
  icon?: { url?: string; override?: string; color?: string }
  time: { created: number; updated: number; active: number; archived?: number }
  sandboxes: string[]
}

type SessionInfo = {
  id: string
  parentID?: string
  projectID: string
  title?: string
  agent?: string
  model?: ModelRef
  location: { directory: string }
  subpath?: string
  cost: number
  tokens: TokenUsage // cost is 0 with local models
  outcome?: "succeeded" | "failed" | "interrupted"
  time: { created: number; updated: number; busy?: number; idle?: number; viewed?: number; archived?: number }
}

type Message = { id: string; time: { created: number }; metadata?: Record<string, unknown> } & (
  | { type: "user"; text: string; files?: PromptFile[]; agents?: { name: string; mention?: Mention }[] }
  | {
      type: "assistant"
      agent: string
      model: ModelRef
      content: AssistantContent[]
      finish?: "stop" | "length" | "tool-calls" | "content-filter" | "error" | "unknown"
      tokens?: TokenUsage
      error?: SessionError
      retry?: { attempt: number; at: number; error: SessionError }
      time: { created: number; firstToken?: number; completed?: number }
    }
  | { type: "idle"; outcome: "succeeded" | "failed" | "interrupted"; error?: SessionError } // end of a turn
  | { type: "agent-switched"; agent: string; previous?: string }
  | { type: "model-switched"; model: ModelRef; previous?: ModelRef }
  | { type: "location-switched"; location: { directory: string }; previous?: unknown }
  | { type: "synthetic" | "system"; text: string; description?: string }
  | { type: "skill"; skill: string; name: string; text: string }
  | {
      type: "shell"
      shellID: string
      command: string
      status: "running" | "exited" | "timeout" | "killed"
      exit?: number
      output?: { output: string; truncated: boolean }
    }
  | {
      type: "compaction"
      status: "running" | "completed" | "failed"
      reason: "auto" | "manual"
      summary?: string
      error?: SessionError
    }
)

type AssistantContent =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | {
      type: "tool"
      id: string
      name: string
      state: ToolState
      time: { created: number; ran?: number; completed?: number }
    }

type ToolState =
  | { status: "streaming"; input: string } // raw partial JSON
  | { status: "running"; input: Record<string, unknown>; metadata: Record<string, unknown> }
  | { status: "completed"; input: Record<string, unknown>; content: ToolContent[]; metadata?: Record<string, unknown> }
  | { status: "error"; input: Record<string, unknown>; error: SessionError; content?: ToolContent[] }

type ToolContent = { type: "text"; text: string } | { type: "file"; uri: string; mime: string; name?: string }
type PromptFile = { data: string; mime: string; name?: string; description?: string; mention?: Mention }

type PermissionRequest = {
  id: string
  sessionID: string
  action: string
  resources: string[]
  save?: string[]
  metadata?: Record<string, unknown>
  message?: string
  source?: { type: "tool"; messageID: string; id: string }
}

type FormInfo = {
  id: string
  sessionID: string
  title: string
  metadata?: { kind?: "question"; tool?: { messageID: string; id: string } }
  fields: FormField[]
}
type FormField = {
  key: string
  title?: string
  description?: string
  type: "string" | "number" | "integer" | "boolean" | "multiselect" | "external"
  options?: { value: string; label: string; description?: string }[]
  custom?: boolean
}
type FormDetail = FormInfo & {
  state:
    | { status: "pending" }
    | { status: "answered"; answer: Record<string, unknown> }
    | { status: "cancelled"; message?: string }
}

type AgentInfo = {
  id: string
  name: string
  description?: string
  mode: "subagent" | "primary" | "all"
  hidden: boolean
  color?: string
  model?: ModelRef
}
type ModelInfo = {
  id: string
  providerID: string
  name: string
  family?: string
  capabilities: { tools: boolean; input: string[]; output: string[] }
  limit: { context: number; output: number }
  status: "alpha" | "beta" | "deprecated" | "active"
  enabled: boolean
}
```

- Fields not listed here may be present. Ignore unknown fields.
- Built-in tool names: `shell`, `read`, `write`, `edit`, `patch`, `glob`,
  `grep`, `webfetch`, `todowrite`, `question`, `subagent`, `skill`, `wait`,
  `cancel`, `classify`, `request_secret`. MCP servers add their own names.

---

## 7. Events

**The envelope** of every `evt.data` on `/api/event`:

```ts
{ id: "evt_…"; type: string; created: number; location?: { directory: string }
  durable?: { aggregateID: string /* sessionID */; seq: number; version: number }
  data: { … } }
```

**Delivery.** Delivery is at most once and has no replay: events are lost
while you are disconnected. Durable events can be replayed per session
through the log stream (section 5.8).

### 7.1 What each event does to the client model

- **Sessions.**
  - `session.created`, `session.renamed`, `session.archived`,
    `session.deleted`, `session.agent.selected` and
    `session.model.selected` update the session list and header.
  - `session.usage.updated` carries `{sessionID, cost, tokens}`.
- **Running state.**
  - `session.execution.started` marks the session as running.
  - `succeeded`, `failed` and `interrupted` mark it idle and append an
    `idle` message with `outcome` (and `error`).
    - The exception is `interrupted` with `reason:"shutdown"`: append
      nothing.
- **Queued prompts.**
  - `session.inbox.enqueued` adds a queued item.
  - `session.inbox.delivered` turns the item `inboxID` into a `user` message
    with the same id. Re-read that message, or build it from the queued
    payload.
  - `session.inbox.cancelled` removes the item.
- **Assistant step.** `session.step.started` creates, or resets, the
  assistant message `assistantMessageID` with `agent` and `model`.
  - `session.step.ended` sets `finish`, `tokens` and `cost`.
  - `session.step.failed` sets `error`.
- **Text and reasoning.**
  - `*.started {ordinal}` pushes an empty part at that ordinal.
  - `*.delta {ordinal, delta}` appends to it.
  - `*.ended {ordinal, text}` **replaces** the part with the final text.
    Always trust `ended`.
- **Tools.**
  - `session.tool.input.started {id, name}` pushes `{status:"streaming", input:""}`.
  - `session.tool.input.delta` appends to the input.
  - `session.tool.called {id, input}` moves the tool to `running`.
  - `session.tool.progress {id, metadata}` replaces the running metadata.
  - `session.tool.success {id, content, metadata?}` moves it to
    `completed`.
  - `session.tool.failed {id, error, content?}` moves it to `error`.
- **Retries.** `session.retry.scheduled {attempt, at, error}` shows
  "retrying".
- **Compaction.** `session.compaction.*` shows the "compacting" state.
- **Revert.** `session.revert.committed {to}` removes the messages from `to`
  onwards.
- **Permissions.**
  - `permission.asked` carries the full `PermissionRequest`. Add it, and
    notify the user if the app is in the background.
  - `permission.replied {sessionID, requestID, reply}` removes it.
- **Forms.**
  - `form.created {form}` adds a form. A question is a form with
    `metadata.kind === "question"`.
  - `form.replied {id}` and `form.cancelled {id}` remove it.
- **Lists to refetch.** `model.updated`, `agent.updated` and
  `project.updated` mean the matching list should be refetched for
  `event.location`. Their `data` is empty, except `project.updated`, which
  carries the `Project`.

**Message IDs from events.** Some messages are derived from an event:
`idle`, `agent-switched`, `model-switched`, `synthetic`, `system`, `shell`,
and `compaction` without `inputID`. Their id is the event id with `evt_`
replaced by `msg_`. That matches what `GET …/message` returns later.

**Dead events.** `session.status` and `session.idle` exist in the schema but
are never published in this version. Use `session.execution.*` together with
`GET /api/session/active`.

---

## 8. Reconnecting and resyncing

The events say what changed. The REST routes say what _is_. After any gap,
trust REST.

- **On every `server.connected`** (the first event of each `/api/event`
  subscription), and after any channel or relay reconnect:
  1. `GET /api/session/active`, then `GET /api/project`.
  2. For every open session screen: `GET …/message?order=desc&limit=50`,
     `GET …/inbox`, `GET …/permission` and `GET …/form`.
  3. Merge the results. Events that arrive during the resync are applied on
     top; `*.ended` always overwrites.
- **On `end` with reason `closed` or `error`:** re-subscribe, then resync
  as above.
- **Mobile:**
  - When the app goes to the background, close the channel. Reconnect and
    resync on return.
  - Alternatively, for one session, replay the log stream with
    `after=<last durable seq seen>` to avoid re-reading pages.
- **Direct paths (3.6):** after `path.lost`, re-subscribe and resync as for
  `end` with `closed`. After `path.resumed {ok:true}` nothing needs a resync.
- **Relay close codes:**
  - `4404` (host left): show the host as offline and poll
    `GET /v1/remote/hosts`.
  - `4401`: sign in again.

---

## 9. Typical flow

1. `GET /v1/remote/hosts` from the relay, then connect, `hello`, derive the
   keys.
2. Send `sub` with id 1 on `/api/event` (types from 5.8). Wait for
   `server.connected`.
3. `GET /api/info`. Then `GET /api/project`, which gives the project list
   with `canonical` directories.
4. For a project:
   - `GET /api/session?directory=<canonical>&parentID=null&archived=false&limit=50`.
   - `GET /api/agent` and `GET /api/model` with
     `location[directory]=<canonical>`.
5. Open a session:
   - `GET /api/session/{id}/message?order=desc&limit=50`, then reverse the
     page.
   - Also read `/inbox`, `/permission` and `/form`.
6. Send a prompt:
   - Optionally `POST …/agent` and `POST …/model`.
   - Then `POST …/prompt {id: "msg_<client generated>", text}`.
   - Render the events as they arrive.
7. `permission.asked` arrives: show it, then `POST …/permission/{rid}/reply`.
8. `form.created` with kind `question` arrives: show the options, then
   `POST …/form/{fid}/reply`.
9. To stop: `POST …/interrupt?resume=true`.

Client-generated message IDs make retries safe. Make them `msg_` followed by
26 characters that sort by time, the same format as the server's.
Phase 2 adds a tiny reference generator to the test fixtures.

---

## 10. Errors

Every API error body is `{"_tag": "<Name>", …}`.

| Status | `_tag`                    | Fields                                                 |
| ------ | ------------------------- | ------------------------------------------------------ |
| 400    | `InvalidRequestError`     | `message`, `kind?`, `field?`                           |
| 400    | `InvalidCursorError`      | `message`                                              |
| 400    | `FormInvalidAnswerError`  | `id`, `message`                                        |
| 401    | `UnauthorizedError`       | Never seen through the host. It would mean a host bug. |
| 403    | `ForbiddenError`          | `message`. Also used by the host's allowlist.          |
| 404    | `SessionNotFoundError`    | `sessionID`, `message`                                 |
| 404    | `MessageNotFoundError`    | `sessionID`, `messageID`, `message`                    |
| 404    | `PermissionNotFoundError` | `requestID`, `message`                                 |
| 404    | `FormNotFoundError`       | `id`, `message`                                        |
| 404    | `AgentNotFoundError`      | `agentID`, `message`                                   |
| 404    | `LocationNotFoundError`   | `location`, `message`                                  |
| 409    | `ConflictError`           | `message`, `resource?`                                 |
| 409    | `SessionBusyError`        | `sessionID`, `message`                                 |
| 409    | `FormAlreadySettledError` | `id`, `message`                                        |
| 500    | `UnknownError`            | `message`, `ref?`                                      |
| 503    | `ServiceUnavailableError` | `message`, `service?`                                  |

Model errors (no model installed, context too long) do not come back as HTTP
errors. They appear as `session.step.failed` and `idle` with
`error: SessionError`. Show `error.message`.

---

## 11. Open questions (draft)

1. The relay's `register.project` describes the whole host, which serves
   several projects. Should the app show it at all? Proposal: show it as
   "last project".
2. Should remote clients get model download (`/download`) and a host status
   route (loaded model, RAM)? These would go through allowlisted plugin RPC
   in a later version.
3. Should the app answer `permission.asked` from a push notification while
   it is closed? That needs a push channel. Upstream already has push
   registration, which a later version could use.
4. Things to confirm against the running v2.6.4 server in phase 2:
   - the exact SSE framing of `/api/experimental/session/{id}/log`;
   - that `location.workspaceID` is stripped from public responses;
   - that `/api/model/default` leaves `data` out when there is no default;
   - whether interrupting a parent stops its subagent sessions.

---

## 12. Upstream source map (opencode v2.6.4)

Paths are under `packages/`.

| Topic               | Upstream source                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| API definition      | `protocol/src/api.ts:147-211`; OpenAPI at `protocol/openapi.json` (175 paths)                                                   |
| Basic auth          | `server/src/auth.ts`, `server/src/middleware/authorization.ts`                                                                  |
| Location rules      | `server/src/location.ts:73-110`, `server/src/middleware/session-location.ts`                                                    |
| Sessions            | `protocol/src/groups/session.ts`, `server/src/handlers/session.ts`                                                              |
| Messages            | `protocol/src/groups/message.ts`, `schema/src/session-message.ts`                                                               |
| Prompt              | `protocol/src/groups/session.ts:384-415`, `schema/src/prompt-input.ts`                                                          |
| Permissions         | `protocol/src/groups/permission.ts`, `core/src/permission.ts:395-458`                                                           |
| Forms and questions | `schema/src/form.ts`, `core/src/tool/plugin/question.ts:50-133`                                                                 |
| Agents and models   | `protocol/src/groups/{agent,model}.ts`, `schema/src/{agent,model}.ts`                                                           |
| Events              | `protocol/src/groups/event.ts:24-80`, `server/src/event-feed.ts`, `schema/src/session-event.ts`, `schema/src/event-manifest.ts` |
| Reference reducer   | `client/src/solid/data.ts:849-1660` (resync at 851-891, 2168-2390)                                                              |
| Errors              | `protocol/src/errors.ts`                                                                                                        |
