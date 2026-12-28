# Authentication, Authorization, OAuth and JWT

> Store passwords safely, run sessions, verify a JSON Web Token correctly, choose lifetimes and revocation, and follow the OAuth code flow with PKCE.

Source: https://sanoy24.github.io/system-design-academy-site/auth/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Who are you, and what may you do? These are two questions, and both need an answer on every request.

A shop has a login page over [TLS](https://sanoy24.github.io/system-design-academy-site/tls/index.md) and stores no plain passwords. Then three things happen in one month. Accounts are taken over with passwords that customers also used elsewhere. A support tool keeps working for a dismissed employee for an hour after the account was disabled. A partner's integration turns out to be able to read every customer's orders, because it was given the same kind of token as the shop's own app.

Each failure is a different question answered badly: **who are you, how do we keep knowing that on the next request, what may you do, and how do we take it back?** 

## What you will learn

By the end of this chapter you should be able to:

- Store passwords so that a stolen table is slow and expensive to use, and explain what multi-factor and passkeys add.
- Run a session safely, and defend it against fixation and CSRF.
- Verify a JSON Web Token correctly and rotate the keys that sign it.
- Choose token lifetimes and a way to revoke, and state the exposure window in numbers.
- Walk through the OAuth authorization code flow with PKCE, and say where OpenID Connect differs.
- Choose between roles, attributes and relationships, and put the check where it cannot be skipped.

You need [security fundamentals](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md) and [API gateways](https://sanoy24.github.io/system-design-academy-site/api-gateways/index.md), which introduced tokens and claims.

## An everyday comparison

A hotel checks your passport once, at the desk. That is **authentication**: establishing who you are. It then gives you a key card. The card opens your room and the gym, not other rooms: that is **authorisation**, deciding what you may do. It stops working on your departure day, and the desk can cancel a lost card.

The comparison fails in one important way. A door can tell the desk's cards from a photograph of one. A server receives only bytes. Whoever copies the bytes of your token is, to the server, you.

Failed authentication gets HTTP status 401 (despite its name, "Unauthorized"). A known caller who is not allowed gets 403, or 404 when even the existence of the thing is private.

## Passwords

### Store a slow, salted hash

The server must check a password without keeping it. It stores a [hash](https://sanoy24.github.io/system-design-academy-site/tls/index.md#hash) and compares hashes at login. A plain fast hash is not enough, for two reasons:

- The same password gives the same hash. One guess is checked against every user at once, and tables of precomputed hashes work.
- Fast hashes are built to be fast, so an attacker with the stolen table can try enormous numbers of guesses.

A **salt** is a random value, different for each password, stored beside the hash and mixed into it. It answers the first problem: each account must be attacked on its own. It is not secret.

A **password hashing function** answers the second. It is deliberately slow, and the better ones need much memory for each guess, which makes attacks on graphics cards costly. The OWASP [password storage advice](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html), as of December 2026:

| Function | Minimum settings |
|---|---|
| **Argon2id** (first choice) | 19 MiB of memory, 2 iterations, parallelism 1 |
| **scrypt** | cost N = 2^17, block size 8, parallelism 1 |
| bcrypt (older systems) | work factor 10; reads at most 72 bytes |
| PBKDF2 (when FIPS rules require) | 600,000 iterations of HMAC-SHA-256 |

A round example, not a measurement: a list of 100 million likely passwords, tried against one hash. At 10 billion guesses a second (fast hash) that takes 0.01 seconds. At 10,000 a second (slow hash) it takes 10,000 seconds, nearly 3 hours, **for each account**. Slowness buys time to detect the theft and reset passwords. It does not save `123456`.

A **pepper** is one more secret, the same for all users, kept **outside the database**, for example in a [secrets manager or KMS](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md#keys). An attacker with only a database dump cannot test guesses at all. The price: changing a leaked pepper requires users to reset, unless you planned versions in advance.

### What to ask of users

The US standard NIST [SP 800-63B, revision 4](https://pages.nist.gov/800-63-4/sp800-63b.html), reverses much old practice:

- At least 15 characters where the password is the only factor, and at least 8 where it is one of several.
- No composition rules ("one digit, one symbol").
- No forced periodic changes. Require a change when there is evidence of compromise.
- Refuse passwords on a **blocklist** of common and breached ones.
- Limit failed attempts: no more than 100 consecutive failures on an account before that login method is disabled.

The attempt limit has its own danger (a stranger can lock your account), which [abuse prevention](https://sanoy24.github.io/system-design-academy-site/abuse-ddos/index.md) deals with.

### Do not reveal who has an account

**User enumeration** means learning which names exist. "No such user" does it openly. Timing does it quietly: if unknown names skip the slow hash, they answer much faster. Return the same message and do the same work, by hashing against a dummy record. Registration and password reset leak the same way: answer "if that address has an account, we sent a message". Compare secrets with a **constant-time** function, whose duration does not depend on how many bytes match.

Password reset deserves as much care as login, because it **is** a login: a random, single-use, short-lived token sent to a channel already on the account, and existing sessions ended afterwards.

## More than one factor

**Multi-factor authentication** (MFA) asks for two different kinds of proof: something you know, something you have, something you are.

**TOTP** is the six-digit code in an authenticator app. Server and app share a secret key at enrolment. Each computes an HMAC over the current time divided into [steps of 30 seconds by default](https://www.rfc-editor.org/rfc/rfc6238.txt), and shortens it to digits. The server may accept a neighbouring step for clock drift, and must not accept the same code twice. Its limits: the server's copy of the key can be stolen, and a fake site can ask you for the code and use it at once. NIST says codes that a person types in [are not phishing-resistant](https://pages.nist.gov/800-63-4/sp800-63b.html). Codes by SMS add the risk of the phone number being taken over.

A **passkey** uses a key pair, through the [WebAuthn](https://www.w3.org/TR/webauthn-3/) browser standard.

1. At registration, the device creates a key pair **for this site**. The server stores only the public key.
2. At login, the server sends a fresh random challenge.
3. The user unlocks the device (fingerprint, face or PIN), and it signs the challenge.
4. The server verifies the signature with the stored public key.

Nothing secret is on the server, and nothing reusable is typed. **Phishing resistance** comes from step 1: each credential is [scoped to one site](https://www.w3.org/TR/webauthn-3/), and the browser will not use it for a look-alike domain. The hard part is recovery. A passkey may be synchronised between a person's devices or live on one hardware key, and whatever recovery you offer is the real strength of the account. If an email link restores access, the account is as safe as the mailbox.

## Sessions

HTTP is [stateless](https://sanoy24.github.io/system-design-academy-site/http/index.md), so after login every request must carry proof. In a **server-side session** the browser holds a long random identifier in a cookie, and the server looks it up in a [shared session store](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md). The identifier means nothing by itself. Logging out deletes the record.

Set the cookie like this (shown on two lines to fit):

```http
Set-Cookie: __Host-session=9fQ2...; Path=/; Secure; HttpOnly;
  SameSite=Lax
```

`Secure` sends it over HTTPS only. `HttpOnly` hides it from scripts, though the browser still attaches it to requests that a script makes, so [cross-site scripting](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md#cross-site-scripting) can still **act** as the user. The [`__Host-` prefix](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie) makes the browser insist on `Secure`, `Path=/` and no `Domain`, so a subdomain cannot set it. Give sessions both an idle timeout and a hard maximum age.

### Session fixation

An attacker first obtains a session identifier from the site, then gets it into the victim's browser. The victim logs in, the server marks **that** identifier as logged in, and the attacker already knows it. The repair is one rule: [issue a new identifier at login](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and at every change of privilege, and kill the old one.

### Cross-site request forgery

A browser attaches cookies according to the destination, not according to the page that made the request. So a page on an evil site can contain a form that posts to `shop.example/transfer`, and the victim's cookie may go with it. The attacker cannot read the reply, but the action happens. This is **CSRF**.

Defences, used together:

- **A CSRF token**: a random value tied to the session, placed in your pages and required in every state-changing request. Another site cannot read it.
- **Check `Sec-Fetch-Site`**, a header the browser sets itself to say whether the request is [same-origin, same-site or cross-site](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html). Old browsers do not send it, so decide what a missing header means.
- **`SameSite`** on the cookie, as [an extra layer](https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/CSRF). `Lax` leaves the cookie off cross-site POSTs but sends it when a link takes the whole page to your site. [Only some browsers default to `Lax`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie), so set it explicitly. "Site" is wider than "origin": a taken-over subdomain is same-site.
- Never change state on a GET.

Cross-site scripting defeats these defences. WebSockets need their own check of [`Origin`](https://sanoy24.github.io/system-design-academy-site/realtime/index.md). An API that authenticates only with an `Authorization` header that your code adds is not exposed to CSRF, because browsers do not add it by themselves.

## Signed tokens

A **signed token** carries the facts itself, so that a service can check it without a lookup. The common form, the JWT, has three base64url parts joined by dots: **header** (algorithm and key identifier), **payload** (the claims) and **signature**. The payload is **encoded, not encrypted**: anyone holding the token can read it. (An encrypted form, JWE, exists and is less common.)

### Who can sign

| Algorithm | Keys | A service that verifies can also |
|---|---|---|
| **HS256** (HMAC) | One shared secret | Create any token |
| **RS256**, **ES256** (signatures) | Private signs, public verifies | Nothing more |

With HS256 across ten services, a leak from the weakest one forges tokens for all. Use signatures when issuer and verifiers are different parties. The issuer publishes its public keys as a [**JWKS**](https://www.rfc-editor.org/rfc/rfc7517.txt) (JSON Web Key Set), each with a key identifier, `kid`, and the token header names the one that signed it.

**Key rotation** then follows the [add, spread, remove](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md#rotation-with-two-valid-secrets) order: publish the new public key, wait longer than verifiers cache the set, start signing with it, wait for the last old token to expire, remove the old key. If a private key leaks, you remove it at once, and every token it signed stops working.

### Two classic mistakes

The header is written by whoever made the token, so it must not decide how the token is checked. The JWT best-practice document, [RFC 8725](https://www.rfc-editor.org/rfc/rfc8725.txt), describes both attacks:

- `alg: none` says "unsigned". Some libraries then "validated" it.
- **Algorithm confusion**: the service expects RS256. The attacker sends HS256, using the **public** key, which everyone has, as the HMAC secret. A verifier that follows the header checks an HMAC with it, and it matches.

The rule is that the verifier holds the list of allowed algorithms, and each key is used with one algorithm only. Then check issuer, audience and expiry, [as the gateway did](https://sanoy24.github.io/system-design-academy-site/api-gateways/index.md#who-is-calling), with a maintained library.

## Access, refresh and revocation

A token that is checked without a lookup cannot be cancelled by deleting anything. The usual design splits the job.

- An **access token** is sent to APIs and lives for minutes.
- A **refresh token** lives much longer, is sent **only** to the authorization server, and is exchanged there for a new access token. The server keeps a record of it, so it can be revoked.

### Rotation with reuse detection

A browser or phone app cannot keep a secret, so a stolen refresh token would work for the thief as well as for the app. [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.txt), the current OAuth security best practice, requires that such clients' refresh tokens be **sender-constrained** (usable only with a key that the client holds) or **rotated**.

With **rotation**, each use returns a new refresh token and spends the old one. A spent token that appears again means two parties hold copies. The server cannot tell which is the thief, so it revokes the whole **family**, every token descended from that login, and the real user signs in again. The [program below](https://sanoy24.github.io/system-design-academy-site/auth/index.md#refresh-token-rotation) shows the catch: if the thief uses the token first, the theft is noticed only when the real app next refreshes. If that app is never opened again, it is not noticed. Also plan for honest reuse: an app that loses a reply and retries looks like a thief. Some servers allow a few seconds of grace, which also gives the thief those seconds.

### How fast can you take it back?

| Design | Longest a revoked access token works | Cost |
|---|---|---|
| Short life only, 10 minutes | 10 minutes | None at request time |
| Deny list of token or session IDs | The time to spread the list | A lookup, and a list to distribute |
| **Introspection** (ask the issuer) | Zero without a cache | A call per request |
| Server-side session | Zero | A store lookup per request |

[Introspection](https://www.rfc-editor.org/rfc/rfc7662.txt) is the standard way to ask the issuer whether a token is still active. Its replies may be cached, "at the cost of liveness": a 60-second cache means up to 60 seconds of exposure. With example figures of 10,000 requests a second from 5,000 active tokens, no cache means 10,000 calls a second. One shared cache with a 60-second life means at most 5,000 ÷ 60, about 83.

A deny list stays small, because an entry can be dropped when its token would have expired anyway. At 100 revocations a minute and 10-minute tokens it holds about 1,000 entries. Decide what happens when the list cannot be fetched: accepting everything, or refusing everything ([fail open or closed](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md)). Revoking a refresh token [does not by itself stop access tokens](https://www.rfc-editor.org/rfc/rfc7009.txt) already issued, unless the server can and does revoke them.

## OAuth 2.0

A budgeting app wants to read your bank transactions. Giving it your bank password gives it everything, for ever. **OAuth 2.0** is a framework for **delegated authorisation**: you let an application do some things on your behalf without giving it your password. It is not a login protocol.

| Role | In the example |
|---|---|
| **Resource owner** | You |
| **Client** | The budgeting app |
| **Authorization server** | The bank's login and consent service |
| **Resource server** | The bank's API |

A **scope** names what is being granted, such as `transactions:read`.

### Authorization code flow with PKCE

```mermaid
sequenceDiagram
  participant U as Browser
  participant C as Client app
  participant A as Authorization server
  C->>U: redirect with state and code_challenge
  U->>A: log in and consent
  A->>U: redirect back with code and state
  U->>C: code and state
  C->>A: code and code_verifier
  A->>C: access token
```

1. The client invents two random values: a `state`, and a **code verifier**. It hashes the verifier into a **code challenge** and remembers both values for this browser.
2. It redirects the browser to the authorization server with its client ID, redirect URI, scope, state and challenge.
3. **You log in at the bank**, not in the app, and approve the scopes.
4. The server redirects back to the registered URI with a short-lived, single-use **authorization code**.
5. The client checks that `state` is the one it sent.
6. The client sends the code **and the verifier** directly to the token endpoint.
7. The server hashes the verifier, compares it with the challenge from step 2, and only then returns tokens. The client sends the access token with each call to the bank's API.

Why two legs? The redirect travels through the browser, where a code can leak through history, logs or a hostile app. **PKCE** (Proof Key for Code Exchange, [RFC 7636](https://www.rfc-editor.org/rfc/rfc7636.txt)) makes a stolen code useless: only whoever started the flow has the verifier. Use the `S256` method. With `plain` the challenge **is** the verifier, so whoever sees the first redirect has it. RFC 9700 requires PKCE for public clients and recommends it for confidential ones, those that hold a secret on a server.

`state` stops an attacker from completing **their own** flow in **your** browser, which would link your app session to their account. (PKCE also protects against this when the server supports it.) **Exact redirect URI matching** stops a server from sending codes to an address an attacker chose: RFC 9700 says the server must compare [the strings exactly](https://www.rfc-editor.org/rfc/rfc9700.txt), with an exception for port numbers on a native app's localhost address. Wildcards and prefix matching are how codes escape.

### Other grants

For a job with no user, such as a nightly report, the **client credentials** grant exchanges the service's own credential for a token. The token stands for the service, so give it only that service's rights.

Two older grants should not be used. In the **implicit** grant the token came back in the redirect address; RFC 9700 says clients should not use it. In the **password** grant the client collected your password; RFC 9700 says it [must not be used](https://www.rfc-editor.org/rfc/rfc9700.txt). **OAuth 2.1**, which gathers these rules and leaves both grants out, was [still an Internet-Draft](https://datatracker.ietf.org/doc/draft-ietf-oauth-v2-1/) in December 2026.

### OpenID Connect

An access token grants the bearer certain actions. It does not tell the client who logged in, or when. **OpenID Connect** (OIDC) is an [identity layer on top of OAuth 2.0](https://openid.net/specs/openid-connect-core-1_0.html). Asking for the scope `openid` also returns an **ID token**: a signed JWT about the login.

| | ID token | Access token |
|---|---|---|
| Read by | The client | The API |
| Audience | The client's ID | The API |
| Says | Who logged in, when, how | What may be done |
| Format | Always a JWT | Anything, often a JWT |

Never send an ID token to an API as proof of permission. Its audience is the client, so an API that accepts it will also accept tokens minted for other purposes. The client checks signature, issuer, audience, expiry and the `nonce` it sent, and identifies the user by the pair of issuer and `sub`, not by email address, which can change or be reassigned.

## Where a browser app keeps tokens

Any script running in your page can read `localStorage`. So one cross-site scripting flaw, or one bad dependency, can copy the tokens and use them from elsewhere. Keeping them only in memory shortens the theft window but does not stop a script that can run a new login flow itself.

[RFC 10017](https://datatracker.ietf.org/doc/rfc10017/), on OAuth for browser apps, describes a **Backend for Frontend** (BFF): a small server of yours does the OAuth exchange, **keeps the tokens**, and gives the browser only a session cookie. It forwards API calls and attaches the access token. It strongly recommends this for business and sensitive applications.

Be precise about what this buys. Injected script can still send requests through the BFF while the page is open. It cannot carry tokens away and use them later. The BFF brings back cookies, so it needs the CSRF defences above, and it is one more service to run. Native mobile apps use the flow with PKCE in the system browser and the platform's secure storage.

## Authorisation

Knowing who is calling answers nothing about what they may do.

| Model | The rule reads | Fits | Weakness |
|---|---|---|---|
| **RBAC** (roles) | "Support staff may view orders" | Organisations with stable job types | Roles multiply for every exception |
| **ABAC** (attributes) | "Same region, office hours, under 500" | Rules about context | Hard to answer "who can see this?" |
| **ReBAC** (relationships) | "Editors of the folder may edit its files" | Sharing, teams, nesting | Needs a graph of relationships |

[ABAC](https://csrc.nist.gov/glossary/term/abac) decides from attributes of the requester and the object. **Relationship-based** access control stores facts such as `doc:7 editor user:ana` and `doc:7 parent folder:2`, then follows them. Google's [Zanzibar](https://research.google/pubs/zanzibar-googles-consistent-global-authorization-system/) is the well-known design. Systems often combine the three.

**Object-level checks** are the point where many real failures happen: not "may users read orders?" but "may **this** user read **order 103**?" Make the ownership part of the query, as in [the injection program](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md#injection-and-access-control), and apply it to lists, exports, search and background jobs too.

### Where the decision is made

A gateway can reject callers with no valid token or a missing scope. It does not know that order 103 belongs to Ben. So the **service that holds the data** must decide, even for [calls from your own services](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md). A central policy service can hold the rules so they are written once: the service asks "may Ana view order 103?" and enforces the answer. That adds latency, and if it fails, deny.

### Stale permissions

Every copy of a permission goes stale. A role written into a token stays until the token expires: the dismissed employee from the opening. Put slow-changing facts in tokens, look up the sensitive ones at the time of use, and set cache lifetimes from how long a wrong "yes" may last. Order matters too: if Ana is removed from a folder and **then** a secret file is added, a check that sees the new file with the old list leaks it. [SpiceDB](https://github.com/authzed/spicedb), open source and inspired by Zanzibar, calls this the [new enemy problem](https://authzed.com/docs/spicedb/concepts/consistency) and lets a caller demand data at least as fresh as a given version.

### Single sign-on

With **single sign-on** (SSO) one **identity provider** authenticates people for many applications, which trust its signed statements. OIDC does this with JWTs. **SAML 2.0**, an older [XML-based standard](https://docs.oasis-open.org/security/saml/Post2.0/sstc-saml-tech-overview-2.0.html) common in companies, does it with signed XML assertions. Gains: one place for MFA and for disabling a leaver. Catch: sessions already open in each application do not end by themselves, and the provider is now a single point of failure.

## Build it

Four small programs. They show mechanisms; in production, use maintained libraries.

### Passwords and one-time codes

Save this as `passwords.py`. It needs a Python built with scrypt, which the python.org builds are.

```python
import hashlib, hmac, secrets, struct

N, R, P = 2**17, 8, 1          # OWASP's minimum for scrypt
PEPPER = secrets.token_bytes(32)    # real one: from a secrets manager
calls = 0


def slow_hash(password, salt, pepper):
    global calls
    calls += 1
    key = hashlib.scrypt(password.encode(), salt=salt, n=N, r=R, p=P,
                         maxmem=256 * 1024 * 1024, dklen=32)
    return hmac.new(pepper, key, "sha256").digest()


def make_record(password):
    salt = secrets.token_bytes(16)
    return salt, slow_hash(password, salt, PEPPER)


users = {name: make_record("correct horse battery staple")
         for name in ("ana", "ben")}
DUMMY = make_record(secrets.token_hex(16))


def login(name, password, pepper=PEPPER):
    salt, stored = users.get(name, DUMMY)   # same work if unknown
    found = slow_hash(password, salt, pepper)
    ok = hmac.compare_digest(found, stored)
    return ok and name in users


print("same password, same record?", users["ana"] == users["ben"])
for label, args in [
        ("right password", ("ana", "correct horse battery staple")),
        ("wrong password", ("ana", "Tr0ub4dor&3")),
        ("unknown user", ("zoe", "Tr0ub4dor&3")),
        ("stolen table, no pepper",
         ("ana", "correct horse battery staple", b"guess"))]:
    before = calls
    print(f"{label:24} {login(*args)!s:5}"
          f"  slow hashes: {calls - before}")


def totp(key, now, digits=6, step=30):
    counter = struct.pack(">Q", now // step)
    mac = hmac.new(key, counter, "sha1").digest()
    offset = mac[-1] & 0x0F
    number = struct.unpack(">I", mac[offset:offset + 4])[0]
    number &= 0x7FFFFFFF
    return str(number % 10**digits).zfill(digits)


print("\nRFC 6238 test value:", totp(b"12345678901234567890", 59, 8))
key, last_used = secrets.token_bytes(20), -1


def check_code(code, now):
    global last_used
    for step in (now // 30, now // 30 - 1):      # allow one step late
        if step > last_used and hmac.compare_digest(
                totp(key, step * 30), code):
            last_used = step
            return True
    return False


code = totp(key, 1_000_000)
print("code used once: ", check_code(code, 1_000_005))
print("same code again:", check_code(code, 1_000_010))
```

```text
same password, same record? False
right password           True   slow hashes: 1
wrong password           False  slow hashes: 1
unknown user             False  slow hashes: 1
stolen table, no pepper  False  slow hashes: 1

RFC 6238 test value: 94287082
code used once:  True
same code again: False
```

`maxmem` matters: these settings need 128 MiB (128 × 8 × 2^17 bytes), and Python's default limit is lower, so without it the call fails. That memory is also a capacity limit for you: 20 logins at the same moment need 2.5 GiB, so limit concurrent hashing and rate limit the endpoint. The unknown user cost one slow hash, like a wrong password. The stored values include no pepper, so a guesser with only the table gets nowhere.

### Verifying a token

Save this as `signing.mjs` and run `node signing.mjs`. It needs public-key signatures, which Python's standard library lacks. `naive` contains the flaws on purpose.

```js
import {
  createHmac, generateKeyPairSync, sign, verify, timingSafeEqual,
} from 'node:crypto';

const b64 = x => Buffer.from(x).toString('base64url');
const json = s => JSON.parse(Buffer.from(s, 'base64url'));
const newKey = () =>
  generateKeyPairSync('ec', { namedCurve: 'P-256' });
const p1363 = key => ({ key, dsaEncoding: 'ieee-p1363' });
const hmac = (secret, text) =>
  createHmac('sha256', secret).update(text).digest();

const jwks = new Map();                 // key id -> public key
const k1 = newKey();
jwks.set('k1', k1.publicKey);

function issue(claims, kid, privateKey) {
  const head = b64(JSON.stringify({ alg: 'ES256', kid }));
  const body = `${head}.${b64(JSON.stringify(claims))}`;
  const sig = sign('sha256', Buffer.from(body), p1363(privateKey));
  return `${body}.${b64(sig)}`;
}

function naive(token) {                 // WRONG: the token picks
  const [h, p, s] = token.split('.');
  const { alg, kid } = json(h);
  if (alg === 'none') return json(p);
  const key = jwks.get(kid);
  const data = Buffer.from(`${h}.${p}`);
  const sig = Buffer.from(s, 'base64url');
  if (alg === 'HS256') {
    const pem = key.export({ type: 'spki', format: 'pem' });
    const want = hmac(pem, data);
    if (sig.length === want.length && timingSafeEqual(sig, want))
      return json(p);
  } else if (verify('sha256', data, p1363(key), sig)) return json(p);
  throw new Error('bad signature');
}

function strict(token, now = 1000) {    // the server picks
  const [h, p, s] = token.split('.');
  const { alg, kid } = json(h);
  if (alg !== 'ES256') throw new Error('algorithm not allowed');
  const key = jwks.get(kid);
  if (!key) throw new Error('unknown key id');
  if (!verify('sha256', Buffer.from(`${h}.${p}`), p1363(key),
    Buffer.from(s, 'base64url'))) throw new Error('bad signature');
  const c = json(p);
  if (c.iss !== 'https://login.shop.example')
    throw new Error('wrong issuer');
  if (c.aud !== 'orders-api') throw new Error('wrong audience');
  if (now >= c.exp) throw new Error('expired');
  return c;
}

function show(label, check, token) {
  let result;
  try { result = `accepted, sub=${check(token).sub}`; }
  catch (e) { result = `rejected: ${e.message}`; }
  console.log(label.padEnd(26), result);
}

const claims = { iss: 'https://login.shop.example',
  aud: 'orders-api', sub: 'ana', exp: 1600 };
const good = issue(claims, 'k1', k1.privateKey);
console.log('payload, no key needed:',
  json(good.split('.')[1]).sub, '\n');
show('good token', strict, good);

const evil = b64(JSON.stringify({ ...claims, sub: 'admin' }));
const none = `${b64('{"alg":"none","kid":"k1"}')}.${evil}.`;
const head = b64('{"alg":"HS256","kid":"k1"}');
const pem = jwks.get('k1').export({ type: 'spki', format: 'pem' });
const confused =
  `${head}.${evil}.${b64(hmac(pem, `${head}.${evil}`))}`;
for (const [name, t] of [['alg none', none],
  ['HS256 with public key', confused]]) {
  show(`naive: ${name}`, naive, t);
  show(`strict: ${name}`, strict, t);
}
show('another service\'s token', strict,
  issue({ ...claims, aud: 'mail-api' }, 'k1', k1.privateKey));
show('expired', t => strict(t, 1700), good);

console.log('\nrotation: publish k2, then sign with it');
const k2 = newKey();
jwks.set('k2', k2.publicKey);
const fresh = issue(claims, 'k2', k2.privateKey);
show('old token', strict, good);
show('new token', strict, fresh);
jwks.delete('k1');
console.log('k1 removed');
show('old token', strict, good);
```

```text
payload, no key needed: ana 

good token                 accepted, sub=ana
naive: alg none            accepted, sub=admin
strict: alg none           rejected: algorithm not allowed
naive: HS256 with public key accepted, sub=admin
strict: HS256 with public key rejected: algorithm not allowed
another service's token    rejected: wrong audience
expired                    rejected: expired

rotation: publish k2, then sign with it
old token                  accepted, sub=ana
new token                  accepted, sub=ana
k1 removed
old token                  rejected: unknown key id
```

The naive function accepted a token that nobody signed, and one "signed" with public information. The strict one differs in one decision: **it chose the algorithm, not the token**. The last lines show rotation: the old token stayed good while both keys were published.

### The code flow

Save this as `oauth_toy.py`. It is a toy that listens on `127.0.0.1:18231`: user "ana" is treated as already logged in and consenting, it speaks plain HTTP, and its tokens are random strings looked up in memory.

```python
import base64, hashlib, hmac, json, secrets, threading
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit

PORT = 18231
CALLBACK = "http://127.0.0.1:9/callback"     # never actually opened
CLIENTS = {"web": {"redirect": CALLBACK},
           "report-job": {"secret": "s3cr3t-for-the-demo"}}
codes, tokens = {}, {}


def s256(verifier):
    digest = hashlib.sha256(verifier.encode()).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def new_token(who):
    token = secrets.token_urlsafe(24)
    tokens[token] = who
    return token


class Server(BaseHTTPRequestHandler):
    def reply(self, status, body=None, location=None):
        data = json.dumps(body or {}).encode()
        self.send_response(status)
        if location:
            self.send_header("Location", location)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        url = urlsplit(self.path)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        if url.path == "/authorize":    # "ana" has already agreed
            client = CLIENTS.get(q.get("client_id"), {})
            if q.get("redirect_uri") != client.get("redirect"):
                return self.reply(400, {"error": "bad redirect_uri"})
            if q.get("code_challenge_method") != "S256":
                return self.reply(400, {"error": "PKCE S256 needed"})
            code = secrets.token_urlsafe(16)
            codes[code] = dict(q, user="ana", used=None,
                               challenge=q["code_challenge"])
            back = urlencode({"code": code, "state": q["state"]})
            return self.reply(302, location=f"{CALLBACK}?{back}")
        bearer = self.headers.get("Authorization", "")[7:]
        if bearer in tokens:
            return self.reply(200, {"orders_of": tokens[bearer]})
        self.reply(401, {"error": "invalid_token"})

    def do_POST(self):
        size = int(self.headers["Content-Length"])
        f = {k: v[0] for k, v in
             parse_qs(self.rfile.read(size).decode()).items()}
        if f["grant_type"] == "client_credentials":
            known = CLIENTS.get(f["client_id"], {}).get("secret", "")
            given = f["client_secret"]
            if known and hmac.compare_digest(known, given):
                token = new_token(f["client_id"])
                return self.reply(200, {"access_token": token})
            return self.reply(401, {"error": "invalid_client"})
        grant = codes.get(f["code"])
        if grant and grant["used"]:          # a second use: revoke
            tokens.pop(grant["used"], None)
            return self.reply(400, {"error": "code used twice"})
        if (not grant or f["client_id"] != grant["client_id"]
                or f["redirect_uri"] != grant["redirect_uri"]
                or s256(f["code_verifier"]) != grant["challenge"]):
            return self.reply(400, {"error": "invalid_grant"})
        grant["used"] = new_token(grant["user"])
        self.reply(200, {"access_token": grant["used"]})

    def log_message(self, *args):
        pass


def call(method, path, form=None, token=None):
    conn = HTTPConnection("127.0.0.1", PORT, timeout=5)
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    conn.request(method, path, urlencode(form) if form else None,
                 headers)
    r = conn.getresponse()
    result = r.status, json.loads(r.read()), r.getheader("Location")
    conn.close()
    return result


def start_login(redirect=CALLBACK):
    state = secrets.token_urlsafe(16)
    verifier = secrets.token_urlsafe(32)
    query = urlencode({
        "response_type": "code", "client_id": "web",
        "redirect_uri": redirect, "state": state,
        "code_challenge": s256(verifier),
        "code_challenge_method": "S256"})
    status, body, location = call("GET", f"/authorize?{query}")
    back = parse_qs(urlsplit(location or "").query)
    return state, verifier, back, (status, body)


def exchange(code, verifier):
    return call("POST", "/token", {
        "grant_type": "authorization_code", "client_id": "web",
        "redirect_uri": CALLBACK, "code": code,
        "code_verifier": verifier})[:2]


server = ThreadingHTTPServer(("127.0.0.1", PORT), Server)
threading.Thread(target=server.serve_forever, daemon=True).start()

state, verifier, back, _ = start_login()
code = back["code"][0]
print("state matches:", back["state"][0] == state)
print("thief has the code, no verifier:",
      exchange(code, "a-guess")[1]["error"])
status, body = exchange(code, verifier)
token = body["access_token"]
print("client with the verifier:", status)
print("call the API:", call("GET", "/orders", token=token)[1])
print("code used again:", exchange(code, verifier)[1]["error"])
print("that token now:", call("GET", "/orders", token=token)[0])

print("changed redirect_uri:",
      start_login(CALLBACK + "/../evil")[3][1]["error"])
state, *_ = start_login()
_, _, planted, _ = start_login()       # someone else's callback
print("planted callback accepted:", planted["state"][0] == state)

status, body, _ = call("POST", "/token", {
    "grant_type": "client_credentials", "client_id": "report-job",
    "client_secret": CLIENTS["report-job"]["secret"]})
print("service token acts as:",
      call("GET", "/orders", token=body["access_token"])[1])
server.shutdown()
```

```text
state matches: True
thief has the code, no verifier: invalid_grant
client with the verifier: 200
call the API: {'orders_of': 'ana'}
code used again: code used twice
that token now: 401
changed redirect_uri: bad redirect_uri
planted callback accepted: False
service token acts as: {'orders_of': 'report-job'}
```

The telling line is the **second** use of the code: it was refused and the first token was revoked too, since one of the two users must be an intruder. The `planted callback` line shows the client rejecting a callback that carries another flow's `state`.

### Refresh token rotation

Save this as `refresh.py`.

```python
import secrets

live, spent, dead_families = {}, {}, set()


def issue(family):
    token = secrets.token_urlsafe(16)
    live[token] = family
    return token


def refresh(token):
    """Return the next refresh token, or say why not."""
    if token in spent:                      # someone used it before
        dead_families.add(spent[token])
        return "REUSE: whole family revoked"
    family = live.pop(token, None)
    if family is None or family in dead_families:
        return "refused"
    spent[token] = family
    return issue(family)


def works(result):
    return "new tokens" if result in live else result


print("The thief is second")
r1 = issue("phone")
print("  app refreshes: ", works(r2 := refresh(r1)))
print("  thief tries r1:", works(refresh(r1)))
print("  app tries r2:  ", works(refresh(r2)))

print("The thief is first")
r1 = issue("laptop")
print("  thief uses r1: ", works(stolen := refresh(r1)))
print("  thief again:   ", works(stolen := refresh(stolen)))
print("  app tries r1:  ", works(refresh(r1)))
print("  thief goes on: ", works(refresh(stolen)))
```

```text
The thief is second
  app refreshes:  new tokens
  thief tries r1: REUSE: whole family revoked
  app tries r2:   refused
The thief is first
  thief uses r1:  new tokens
  thief again:    new tokens
  app tries r1:   REUSE: whole family revoked
  thief goes on:  refused
```

In story two the thief got two new tokens before anyone noticed. Rotation **detects** theft when both parties use the token; it does not prevent the first use. It also does not touch access tokens already issued.

## Worked example

The shop from the opening redesigns. Each caller gets its own answer.

**Customers in the browser.** Passkeys offered first; passwords at least 15 characters with a breached-password check, hashed with Argon2id, and MFA offered. The web app uses a server-side session in a `__Host-` cookie. No tokens reach the browser, and logout deletes one record.

**The mobile app.** Authorization code with PKCE. Access tokens of 10 minutes, rotating refresh tokens with reuse detection.

**The partner integration.** Client credentials, scope `orders:read`, **and** a rule that the partner may read only orders that came through that partner. The scope limits the kind of action; the object check limits which rows.

**Support staff.** SSO with required MFA. Role `support` allows viewing an order when a support case refers to it, and each view goes to the [audit log](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md#supply-chain-audit-logs-and-private-data). Because 10 minutes is too long after a dismissal, the support tool checks a deny list of disabled staff. The list is pushed on change, and reloaded every 30 seconds in case a push is lost, so the window is at most 30 seconds while the reload works. If the list is older than 5 minutes, the tool refuses staff requests.

**Between services.** The gateway verifies the user's token. Services authenticate each other with [mutual TLS](https://sanoy24.github.io/system-design-academy-site/tls/index.md), and the order service receives the user's identity and applies the ownership rule itself.

## Trade-offs

| Choice | Gains | Pays with |
|---|---|---|
| Server-side sessions | Instant logout, small cookie | A store on every request |
| Signed access tokens | Local checks, works across services | Revocation waits, key management |
| Your own login | Full control | Recovery, MFA, breaches are yours |
| External identity provider | Expert operation, SSO | Cost, dependency, lock-in |
| Central authorisation service | One rulebook, auditable | Latency; its outage stops requests |

Most teams should not build an authorization server. And one web application with one server side needs no JWT and no OAuth for its own users: a session cookie is simpler and easier to revoke.

## In real systems

- **Auth0** implements [refresh token rotation with automatic reuse detection](https://auth0.com/docs/secure/tokens/refresh-tokens/refresh-token-rotation): presenting a spent token invalidates the whole token family.
- **Google's Zanzibar** serves authorisation for many Google products. Its paper reports trillions of access control lists and a [95th-percentile latency under 10 milliseconds](https://research.google/pubs/zanzibar-googles-consistent-global-authorization-system/), with attention to the order of permission and content changes.
- **SpiceDB** lets each check [choose its consistency](https://authzed.com/docs/spicedb/concepts/consistency), trading fresher data against speed with a version token it calls a ZedToken.
- **Go** has since version 1.25 a built-in [CrossOriginProtection](https://pkg.go.dev/net/http#CrossOriginProtection) type, a CSRF defence based on the browser's `Sec-Fetch-Site` header.

## Common mistakes

**Using a fast hash, or your own scheme, for passwords.** A stolen table falls fast.

**Treating a JWT as secret.** Its payload is readable by anyone who sees it.

**Accepting whatever algorithm the header names.** That is forgery.

**Long-lived access tokens "to avoid refresh complexity".** The lifetime is your revocation delay.

**"We use OAuth for login."** Without OIDC, a client that treats any valid access token as "this user logged in" can be handed a token issued to another application.

**"HttpOnly cookies make XSS harmless."** The script cannot read the cookie and can still use it.

**Checking permission on the detail page but not the export or the list.** Every path to the data needs the rule.

**Disabling an account and forgetting its sessions, refresh tokens and API keys.** The door is shut and the windows are open.

## Exercises

### 1. Which mechanism?

Choose for each: (a) a cron job uploads reports to your API; (b) a third-party app posts to a user's calendar; (c) your web shop's own customers; (d) an app wants to know who the user is, using their work account.

<details><summary>Solution</summary>

(a) Client credentials, or a [workload identity](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md#the-first-secret) if the platform offers one. (b) Authorization code with PKCE and a narrow scope. (c) A server-side session cookie after your own login (or OIDC with a provider); no need to expose tokens. (d) OpenID Connect (or SAML), and identify the person by issuer and subject.

</details>

### 2. Change the verifier

In `signing.mjs`, delete the line in `strict` that checks the audience. Which output line changes, and what could an attacker do in a real system?

<details><summary>Solution</summary>

The line for another service's token becomes `accepted, sub=ana`. Anyone holding a token that was issued for the mail service, including a dishonest or breached mail service itself, can call the orders API as that user. The signature is genuine, so nothing else catches it.

</details>

### 3. Exposure window

Access tokens live 15 minutes. Verifiers cache the signing key set for 1 hour. A private key is stolen. You publish a new key and remove the old one at once. What happens, and how long can the thief forge tokens?

<details><summary>Solution</summary>

A verifier with a cached set still trusts the old key for up to 1 hour, and the thief can mint new tokens with any expiry, so the token lifetime does **not** limit this. Exposure lasts up to the cache time. Meanwhile new genuine tokens carry an unknown `kid`; verifiers should refetch on an unknown `kid`, but must rate limit that, or random `kid` values become a way to flood the issuer. To shorten exposure, shorten the cache or push an immediate reload.

</details>

### 4. Forge a request

A site accepts `POST /email` with a form body and authenticates by a session cookie with no `SameSite` attribute and no token. Describe the attack and two independent fixes.

<details><summary>Solution</summary>

Another site hosts a form pointing at `/email` with the attacker's address and submits it by script. In a browser that does not default to `Lax`, the victim's cookie goes too, and the address changes. Then "reset password" gives the account to the attacker. Fixes: require a CSRF token tied to the session; reject requests whose `Sec-Fetch-Site` is `cross-site`; also set `SameSite=Lax` explicitly. Requiring the current password to change the email address limits the damage even if a defence fails.

</details>

### 5. Design challenge

A document tool lets owners share folders with people and teams; folders nest. Some documents must be visible to nobody outside legal, whatever the sharing says. Design the authorisation.

<details><summary>Solution</summary>

Relationships for sharing: `viewer`, `editor`, `owner` and `parent` edges, and team membership, so that access follows the folder tree. An attribute rule on top for the legal label, evaluated as a **deny** that overrides any relationship. Decide in the document service, or ask a central service from it, and apply the same check to search results, previews, exports and notifications. Caching: short, and after a permission change require data at least as fresh as that change. When the check cannot be made, deny. Record who was granted what.

</details>

## Check your understanding

```quiz
? Why is a salt needed if the password hash is already slow?
% Design
- It makes each single guess slower :: A salt adds almost no computing time.
+ It stops one guess from being tested against all users at once :: Yes. Each account must be attacked separately, and precomputed tables are useless.
- It keeps the hash secret from attackers :: The salt is stored beside the hash and is not secret.
- It lets the server recover the password :: Hashing stays one way.
@ password storage

? A login endpoint returns "invalid name or password" for both cases, but unknown names answer in 2 ms and known ones in 200 ms. What is wrong?
% Debugging
- Nothing, the messages are identical :: The duration says what the text does not.
+ Timing reveals which accounts exist :: Yes. Hash against a dummy record when the name is unknown.
- The hash is too slow and should be made faster :: Speeding it up helps attackers with a stolen table.
- TLS should hide the timing :: TLS hides content, not how long the server took.
@ user enumeration

? A user types a TOTP code into a convincing fake site. Which login method would have protected them?
% Scenario
- A longer password :: The fake site receives it whatever its length.
- A code with 8 digits :: It can be relayed just as fast.
+ A passkey :: Yes. It is scoped to the real site and will not sign for another domain.
- A code sent by SMS :: It is typed by hand too, so it can be relayed.
@ phishing resistance

? After login, the application keeps the session ID the browser already had. What attack is possible?
% Debugging
- CSRF :: CSRF uses the victim's own cookie and needs no knowledge of its value.
+ Session fixation :: Yes. An attacker who planted the ID now holds a logged-in session.
- SQL injection :: The ID's age has nothing to do with query building.
- Algorithm confusion :: That concerns token verification.
@ sessions

? An API verifies JWTs with a library that reads the algorithm from the header and uses the public key it has configured. What must change?
% Scenario
- Keep the public key secret :: A public key is meant to be published, and hiding it is no defence.
- Use longer keys :: The attack does not break the key.
+ Fix the allowed algorithm in the verifier :: Yes. Otherwise HS256 with the public key as secret, or none, may be accepted.
- Encrypt the payload :: Forgery is about the signature, not about reading.
@ JWT

? Access tokens last 10 minutes and are checked locally. A user's account is disabled. What is true?
% Scenario
- Their requests stop at once :: A local check does not consult the account.
- Revoking the refresh token stops their requests at once :: It stops new access tokens, not the one they hold.
+ An issued token can work for up to 10 minutes :: Yes, unless services also consult a deny list or introspect.
- The token stops working at the next rotation of the signing key, so within a minute :: Keys rotate far less often than that.
@ revocation

? Which statement about PKCE is right?
% Design
- The `plain` method is as good as `S256` :: With plain, the value in the first redirect is the verifier itself.
+ A stolen code is useless without the verifier :: Yes. Only the party that started the flow has it.
- It replaces the need for TLS :: Tokens and codes still need a protected channel.
- It proves who the user is :: It binds the code to the flow. Identity comes from OIDC.
@ PKCE

? A mobile app sends its ID token to your API as `Authorization: Bearer`. Why is this wrong?
= The ID token is a statement to the client that a user logged in: its audience is the client, and it grants no permission at the API. An API that accepts it will accept tokens made for other purposes. The app should send an access token whose audience is the API.
! Who is the audience?
@ OpenID Connect

? A browser app moves tokens from localStorage into a BFF. An XSS flaw remains. What can the injected script still do?
% Scenario
- Nothing, because it has no token :: It does not need one to make the browser send requests.
- Read the HttpOnly session cookie and copy it :: HttpOnly stops scripts from reading it.
+ Send requests through the BFF while the page is open :: Yes. The theft of tokens is gone, the misuse of the live session is not.
- Change the BFF's stored refresh token :: The browser never has access to it.
@ BFF

? The gateway checks that the token has the scope `orders:read`. Why is that not enough?
= The scope says what kind of action the caller may take, not on which objects. The order service must check that this user or partner may see this particular order, or anyone with the scope can read all of them by changing the ID.
@ object-level authorisation
```

## Summary

- **Authentication** establishes who; **authorisation** decides what. Both are needed on every request.
- Store passwords with a **salt** and a **slow, memory-hard** hash, optionally a **pepper**. Reveal nothing about which accounts exist. **Passkeys** resist phishing; typed codes do not.
- Sessions need a fresh ID at login and **CSRF** defences.
- A **JWT** is readable by anyone. The verifier chooses the algorithm and checks issuer, audience and expiry. Rotate keys through a **JWKS**.
- Short **access tokens** plus rotated **refresh tokens** bound the exposure window; a deny list or introspection shortens it at a price.
- **OAuth 2.0** delegates access; the **code flow with PKCE** is the one to use; **OpenID Connect** adds identity.
- Authorise **each object**, in the service that holds it, and treat every cached permission as possibly stale.

All of this decides who may do what. An attacker can also send millions of perfectly valid requests: guessing passwords, creating accounts, or simply drowning the service. That is [abuse prevention and DDoS](https://sanoy24.github.io/system-design-academy-site/abuse-ddos/index.md).

## Mastery checklist

```checklist
I can say which settings to use for password hashing and why it must be slow and salted.
I can explain why passkeys resist phishing and TOTP codes do not.
I can protect a cookie session against fixation and CSRF, and say what HttpOnly does not stop.
I can list the checks a token verifier must make and describe the two algorithm attacks.
I can choose lifetimes and a revocation method and state the exposure window.
I can draw the code flow with PKCE and explain state, the verifier and exact redirect matching.
I can choose RBAC, ABAC or relationships and place the object check correctly.
```
