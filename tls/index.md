# TLS and Certificates

> Symmetric and asymmetric encryption, hashes and signatures, then the TLS 1.3 handshake step by step, chains of trust and common certificate errors.

Source: https://sanoy24.github.io/system-design-academy-site/tls/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Encryption is worth nothing if you do not know who is at the other end. TLS gives you both, in one round trip.

You sit in a café, join the free Wi-Fi and log in to your bank. Every byte you send passes through the café's router, then through equipment owned by companies you have never heard of. Any of them could keep a copy. Any of them could change a byte. One of them could answer in your bank's place.

Yet banking from a café is normally fine. In one round trip, two computers that have never met agree on a secret while others listen to every word, and your browser becomes satisfied that the other end really is the bank.

The protocol that does this is **TLS**, Transport Layer Security. It is the "S" in HTTPS, and it also protects database connections, email and most traffic between services. It is also one of the more common causes of sudden, total outages, because a certificate has a date after which it stops working.

## What you will learn

By the end of this chapter you should be able to:

- Say what symmetric encryption, asymmetric cryptography, hashes, MACs and signatures each do, and which problem each solves.
- Follow the TLS 1.3 handshake and say what every step is for.
- Explain what a certificate proves, how a chain of trust works, and what a client checks.
- Explain forward secrecy, session resumption, and why 0-RTT data can be replayed.
- Diagnose the common certificate errors, and plan renewal so that nothing expires.

You need [HTTP](https://sanoy24.github.io/system-design-academy-site/http/index.md) and, from [TCP and UDP](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md), the idea of a handshake and a round trip. No mathematics beyond remainders after division.

## Three separate problems

Suppose you must exchange letters with someone through a postman you do not trust. You want three things, and they are different:

1. **Confidentiality.** The postman cannot read the letter.
2. **Integrity.** If the postman changes a word, the recipient notices.
3. **Authentication.** The recipient is sure who wrote it, and you are sure who you are writing to.

It is easy to get one and believe you have all three. A locked box keeps a letter private, but if the postman sent you the box and kept a key, you have locked your secret up for the postman. An encrypted conversation with an impostor is perfectly private and completely useless. **Without authentication, encryption protects nothing**, because someone in the middle can hold one private conversation with you and another with the server, and pass messages between them. This is called a **man-in-the-middle** attack.

TLS solves all three. It does it by combining a few small tools.

## The tools

The rule for all of them: the method is public and studied by many people, and only the **keys** are secret. A key is a long random number.

### Symmetric encryption

**Symmetric encryption** uses the same key to scramble (encrypt) and unscramble (decrypt). It is like a box with one key that both of you hold. AES and ChaCha20 are the usual methods. They are very fast, often helped by instructions built into the processor.

Its problem is obvious: how do the two sides get the same key, when everything they send can be read?

### Asymmetric encryption

**Asymmetric** (or public-key) cryptography uses a **pair** of keys that belong together: a **public key**, which you may give to anyone, and a **private key**, which never leaves you. What one does, only the other can undo or check.

In **asymmetric encryption**, anyone can encrypt with your public key and only you can decrypt. It is like handing out open padlocks: anyone can snap one shut on a box, and only you have the key that opens it.

It is far slower than symmetric encryption and handles only small amounts, so no protocol encrypts your video stream this way. Public-key methods are used briefly at the start, to set up symmetric keys and to prove identity. TLS 1.3, as it happens, uses public keys for two jobs that are not "encrypt this message": key exchange and signatures.

### Key exchange

A **key exchange** lets two parties arrive at the same secret by sending each other only public values. The classic method is **Diffie-Hellman**. A common picture is mixing paint:

1. You both agree, in the open, on a starting colour.
2. Each of you privately picks a secret colour, mixes it into the start, and sends the mixture.
3. Each adds their own secret colour to the mixture received.

You both end with the same three colours mixed. A watcher saw the two mixtures, but cannot unmix them. In the real method the "mixing" is arithmetic that is easy to do and, as far as anyone knows, practically impossible to undo at the sizes used. You will run a toy version below.

A key exchange on its own gives confidentiality against a listener, and nothing against an impostor: you have a shared secret with *someone*.

### Hash

A **hash function** turns any amount of data into a short, fixed-size fingerprint, such as 32 bytes for SHA-256. The same input always gives the same output, a changed input gives an unrecognisably different one, and you cannot practically work backwards or find two inputs with the same output.

A hash needs no key, so it proves nothing about *who*. Anyone who changes a message can compute the new hash.

### MAC and authenticated encryption

A **message authentication code** (MAC) is a fingerprint computed from the data **and a shared key**. Only someone with the key can make a correct one, so it shows that the message came from a key holder and was not altered. HMAC builds one from a hash function.

Encryption alone does not stop an attacker from flipping bits in the scrambled data. So modern protocols use **authenticated encryption** (the usual term is AEAD): one operation that encrypts and also produces a tag, and refuses to decrypt if anything was altered. AES-GCM and ChaCha20-Poly1305 are the common ones.

### Digital signature

A **digital signature** is made with a private key and checked with the matching public key. Anyone can check it; only the holder of the private key could have made it.

That is the difference from a MAC. With a MAC, whoever can check can also create, so it cannot show a third party who wrote something. A signature can, and that is what lets a stranger trust a statement.

| Tool | Answers | Used in TLS for |
|---|---|---|
| Symmetric encryption (one shared key) | Can others read it? | All your data |
| Key exchange (fresh values on each side) | How do we share a key? | Agreeing the secret |
| Hash (no key) | Has it changed? Not *who* | Fingerprints of the handshake |
| MAC or AEAD tag (shared key) | Was it altered by someone without the key? | Every encrypted record |
| Signature (private signs, public checks) | Who vouches for this? | Proving identity |

## Certificates: whose public key is this?

A signature lets a server prove it holds a private key. But an impostor has private keys too. What the client needs is a trustworthy link between a **name** and a **public key**.

A **certificate** is that link. It is a small file that says, in effect:

> This public key belongs to the holder of `example.com`. Valid from this date to that date. May be used to identify a server. Signed by *so-and-so*.

It contains nothing secret. A server sends it to everyone who connects. The secret is the matching private key, which stays on the server.

The signer is a **certificate authority** (CA): an organisation that checks that whoever asks for a certificate controls the name, then signs it. It is the same arrangement as a passport. A border officer has never met you, but trusts the government that issued the document and can check that it is genuine.

### Chain of trust

Why trust the CA's signature? Because its key is also in a certificate, signed by another CA, and so on up to a **root certificate**, which signs itself. Your operating system or browser ships with a list of root certificates it has decided to trust, called the **trust store**.

```mermaid
flowchart TB
  R["Root CA certificate<br/>already in your trust store"] -->|signs| I["Intermediate CA certificate<br/>sent by the server"]
  I -->|signs| L["Server certificate: example.com<br/>sent by the server"]
```

1. The server sends its own certificate (the **leaf**) and the **intermediate** certificates above it.
2. The client checks that the leaf's signature was made by the intermediate's key, and the intermediate's by a root that the client already holds.
3. Trust flows downwards from something you had before the connection began.

The root's private key is precious: whoever holds it can create a certificate for any name. So it is kept offline and used rarely, to sign intermediates. The intermediates do the daily work, and if one is compromised it can be withdrawn without replacing the root in billions of devices.

Here is a real chain, as printed by `openssl s_client -connect example.com:443 -servername example.com` in December 2026, shortened to names (`s:` is the subject, `i:` the issuer):

```text
 0 s:CN=example.com
   i:CN=Cloudflare TLS Issuing ECC CA 3
 1 s:CN=Cloudflare TLS Issuing ECC CA 3
   i:CN=SSL.com TLS Transit ECC CA R2
 2 s:CN=SSL.com TLS Transit ECC CA R2
   i:CN=SSL.com TLS ECC Root CA 2022
 3 s:CN=SSL.com TLS ECC Root CA 2022
   i:CN=AAA Certificate Services
```

Each line's issuer is the next line's subject. The last entry lets old devices that do not yet trust the newer root reach an older one. A newer device stops as soon as it meets a certificate it trusts.

### What the client checks

A valid signature is not enough. The client checks, and refuses the connection if any check fails:

- **The chain** leads to a trusted root, and every certificate above the leaf is marked as allowed to act as a CA.
- **The dates** of every certificate include now. This relies on the client's clock being roughly right.
- **The name** you asked for appears in the certificate's *subject alternative names*. A certificate for `example.com` does not cover `api.example.com` unless it says so, either by listing it or with a wildcard such as `*.example.com`, which covers one level.
- **The purpose**: this certificate may be used by a server.
- **Revocation**, to a varying degree: whether the CA has withdrawn it early, for example after a key leak.

Revocation is the weak point. Certificate lists are large, clients differ in how strictly they check, and a lookup that fails is often ignored so that the web does not break when a CA's service is down. The practical answer has been to make certificates **short-lived**, so that a stolen key stops being useful soon anyway.

A certificate tells you that you have reached the holder of the name. It says nothing about whether that holder is trustworthy.

## The TLS 1.3 handshake

TLS 1.3 is the current version. The handshake has to agree on algorithms and keys, and authenticate the server, using as few round trips as possible. It uses one.

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  C->>S: ClientHello, with key share
  S->>C: ServerHello, with key share
  S->>C: Certificate, CertificateVerify, Finished
  C->>S: Finished, then the HTTP request
  S->>C: HTTP response
```

**1. ClientHello.** The client sends the versions and encryption methods it supports, a random number, and its half of a key exchange (the **key share**). It guesses which method the server will pick, so the exchange does not need an extra trip. (If it guesses wrong, the server asks it to try again, and that costs a round trip.) It also names the site it wants, in a field called **SNI** (server name indication), so that a server hosting many sites can choose the right certificate. It lists the application protocols it speaks, such as HTTP/2, in a field called **ALPN**.

**2. ServerHello.** The server chooses, and sends its own key share. Both sides can now compute the same shared secret, and derive symmetric keys from it. **Everything after this message is encrypted.**

**3. Certificate.** The server sends its chain. Because it is already encrypted, a listener cannot see it.

**4. CertificateVerify.** The server signs a hash of **the whole handshake so far** with its private key. This is the step that proves identity. A certificate is public and could be copied by anyone; only the real owner can sign with its key. And because the signature covers this handshake, including both key shares, an impostor cannot replay an old one or swap in a key share of their own.

**5. Finished.** Each side sends a MAC over the handshake, made with the new keys. If anyone altered anything in flight, such as removing the stronger options from the ClientHello to force a weaker choice, the MACs do not match and the connection is dropped.

The client verifies, sends its Finished, and can send its request immediately behind it. So the encrypted request leaves **one round trip** after the ClientHello.

What did an observer learn? The IP addresses, the sizes and timing of messages, and what was in the ClientHello, including the server name in SNI. Not the certificate, not the URL path, not the headers, not the content. (An extension to hide the server name exists, but do not assume it is in use.)

Two further points. In TLS 1.3 the server's long-term private key is used **only to sign**. It never encrypts your data or the shared secret. And the handshake above authenticates only the server. The server can also ask the client for a certificate, which is called **mutual TLS** (mTLS) and is used between services; users on the web usually prove who they are inside the connection instead.

A newer key exchange, `X25519MLKEM768` ([RFC 10024](https://www.rfc-editor.org/rfc/rfc10024)), combines Diffie-Hellman with a method designed to resist quantum computers, so that traffic recorded today stays protected even if one of the two is broken later. It changes the size of the key shares, not the shape of the handshake.

## Forward secrecy

Imagine an attacker records your encrypted traffic for a year, and then steals the server's private key. Can they read the recordings?

In an older style of TLS, the client encrypted the secret with the server's public key and sent it. Whoever later obtained the private key could decrypt that secret from the recording, and then everything else.

TLS 1.3 removed that. The shared secret comes from a key exchange whose private values are **created fresh for the connection and then thrown away**. The long-term key only signs. Stealing it later reveals nothing about past traffic; it lets the thief *impersonate* the server from now on, until the certificate is revoked or expires. This property is **forward secrecy**.

It limits damage; it does not remove it. Someone who is inside your server while the connections are open can read them, and plaintext in your logs is as readable as ever.

## Resumption and 0-RTT

### Session resumption

After a handshake, a server may send the client a **session ticket**: a secret, usable later, that stands for "we have already authenticated each other". TLS 1.3 lets a ticket live for at most seven days.

On the next connection the client presents it, and the server can skip the certificate and signature. That saves computation and bytes. It usually still does a fresh key exchange, so forward secrecy is kept, and it still takes **one round trip**.

A detail for server farms: the ticket must be readable by whichever server gets the next connection. If each server keeps its own ticket key, resumption mostly fails behind a load balancer. If they share one, that key becomes a sensitive secret that must be rotated.

### 0-RTT

With a ticket, the client can go further and send application data **in the very first packet**, encrypted with a key derived from the ticket. This is **0-RTT** or *early data*: the request arrives with no handshake delay at all (over TCP, the TCP handshake still costs its round trip; over QUIC, the request really is in the first flight).

The price is serious. Early data is not tied to anything fresh from the server, so **an attacker who copies that first packet can send it again**, and the server may accept it as a new request. This is a **replay**. The attacker cannot read it, and does not need to. If it says "pay 20", replaying it pays again. Early data also has no forward secrecy by default.

So the rule is: **only requests that are safe to repeat may go in early data.** For HTTP, [RFC 8470](https://www.rfc-editor.org/rfc/rfc8470) says clients must not send unsafe methods that way, and gives servers the status code `425 Too Early` to say "send this again after the handshake". Recall that a method is [safe](https://sanoy24.github.io/system-design-academy-site/http/index.md#methods-what-you-are-asking-for) if it only reads, and remember that a `GET` which changes data breaks this rule silently. Servers can reduce replays, for example by allowing each ticket to be used once, but that is hard to do across many machines. Many sites leave 0-RTT off, or allow it only for static content.

## Certificate lifetimes, expiry and renewal

Every certificate has an end date. One second after it, every client that checks refuses to connect. There is no gradual degradation: the service works, and then it does not.

Public certificates keep getting shorter. The rules that public CAs must follow, the CA/Browser Forum's [Baseline Requirements](https://cabforum.org/working-groups/server/baseline-requirements/requirements/), set the maximum validity of a server certificate at:

| Issued from | Longest allowed |
|---|---|
| 15 March 2026 | 200 days |
| 15 March 2027 | 100 days |
| 15 March 2029 | 47 days |

[Let's Encrypt](https://letsencrypt.org/2025/12/02/from-90-to-45), a free CA, issues 90-day certificates by default as of December 2026, and has announced 64 days from February 2027 and 45 days from February 2028.

With lifetimes like these, renewing by hand is not a plan. The **ACME** protocol ([RFC 8555](https://www.rfc-editor.org/rfc/rfc8555)) lets a program prove control of a name and fetch a certificate with no person involved. Proof is usually by serving a given file on the website over port 80, or by creating a given DNS record; the DNS way is the one that works for wildcard certificates.

A renewal setup that holds up has four parts:

1. **Renew early**, with a good part of the lifetime left, so there is time to fix a failure. About two thirds of the way through is a common choice.
2. **Load the new certificate into the running servers.** A new file on disk changes nothing until the process reads it.
3. **Monitor what the server actually serves**, from outside, and alert on days left. Monitoring the renewal job alone misses a job that succeeds but never deploys.
4. **Keep an inventory.** The certificate that expires is usually the forgotten one: an internal service, a payment callback, a mail server, or a CA certificate of your own.

## TLS termination, in brief

Someone has to hold the private key and do the handshake. Often it is not your application but a proxy, [load balancer](https://sanoy24.github.io/system-design-academy-site/scalability/index.md) or CDN in front of it. The encrypted connection ends there, which is called **TLS termination**.

```mermaid
flowchart LR
  C["Client"] -->|TLS| P["Proxy<br/>holds the certificate"]
  P -->|"TLS or plain"| A["Application"]
```

1. The client's TLS connection ends at the proxy, which can now read the request and decide where it goes.
2. From there to the application is a second connection. It may be encrypted again, or not.

Termination puts certificates in one place and lets the proxy route on paths and headers. The cost is that the proxy sees everything, and that the second hop is unprotected unless you protect it. "It is inside our network" is a weak argument: networks are shared, and one compromised machine can listen. [Reverse proxies and load balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) covers the choices.

## Build it

### The tools, in Python's standard library

Save as `primitives.py`. The last two parts use numbers small enough to follow, which also makes them trivially breakable. Never build your own cryptography for real use.

```python
import hashlib
import hmac
import secrets

# 1. A hash: a short fingerprint. Change a letter, all of it changes.
for text in [b"pay Amina 10", b"pay Amina 90"]:
    print(text.decode(), "->", hashlib.sha256(text).hexdigest()[:32])

# 2. A MAC: a fingerprint that only holders of the key can make.
key = secrets.token_bytes(32)
message = b"pay Amina 10"
tag = hmac.new(key, message, hashlib.sha256).digest()

def accept(msg, t):
    good = hmac.new(key, msg, hashlib.sha256).digest()
    return hmac.compare_digest(good, t)

print("untouched accepted:", accept(message, tag))
print("altered accepted:  ", accept(b"pay Amina 90", tag))

# 3. Key exchange (Diffie-Hellman) with toy numbers. NOT secure.
p, g = 2087, 5                        # public: everyone may see these
a = secrets.randbelow(p - 2) + 1      # client's secret, never sent
b = secrets.randbelow(p - 2) + 1      # server's secret, never sent
A = pow(g, a, p)                      # client sends this
B = pow(g, b, p)                      # server sends this
print("sent in the open:", A, "and", B)
print("client computes: ", pow(B, a, p))
print("server computes: ", pow(A, b, p))

# 4. A signature (textbook RSA) with toy numbers. NOT secure.
n, e, d = 3233, 17, 2753              # (n, e) public, d private

def digest(msg):
    return int.from_bytes(hashlib.sha256(msg).digest()) % n

signature = pow(digest(message), d, n)          # needs the private key
print("signature:", signature)
print("verifies: ", pow(signature, e, n) == digest(message))
forged = (signature + 1) % n
print("forged:   ", pow(forged, e, n) == digest(message))
```

One run (the key exchange numbers change every time):

```text
pay Amina 10 -> 9e6ee3777a8df9e63e62bc245c18f818
pay Amina 90 -> 98750d83326491c625ab582ca275ba79
untouched accepted: True
altered accepted:   False
sent in the open: 591 and 1750
client computes:  802
server computes:  802
signature: 2610
verifies:  True
forged:    False
```

`pow(g, a, p)` is "g to the power a, keeping the remainder after dividing by p". Both sides reach the same number because raising to `a` and then `b` gives the same result as `b` and then `a`. `compare_digest` compares two tags in a way whose timing does not reveal how many bytes matched.

### Your own certificate authority

Now build a real chain: a root, an intermediate and a server certificate. You need the `openssl` command. In Git Bash on Windows, first run `export MSYS_NO_PATHCONV=1`, or the `/CN=...` arguments are mistaken for file paths. Save as `make_certs.sh`:

```bash
set -e
ec="-newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes"

# The root signs itself. Clients will be told to trust it.
openssl req -x509 $ec -days 3650 -subj "/CN=Course Root" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -keyout root.key -out root.crt

# The intermediate: a CA whose certificate the root signs.
openssl req $ec -subj "/CN=Course Intermediate" \
  -keyout int.key -out int.csr
printf '%s\n' "basicConstraints=critical,CA:TRUE,pathlen:0" \
  "keyUsage=critical,keyCertSign,cRLSign" > int.ext
openssl x509 -req -in int.csr -CA root.crt -CAkey root.key \
  -CAcreateserial -days 365 -extfile int.ext -out int.crt

# The server's certificate: name "localhost", valid for 30 days.
openssl req $ec -subj "/CN=localhost" \
  -keyout server.key -out server.csr
printf '%s\n' "basicConstraints=critical,CA:FALSE" \
  "keyUsage=critical,digitalSignature" \
  "extendedKeyUsage=serverAuth" \
  "subjectAltName=DNS:localhost" > server.ext
openssl x509 -req -in server.csr -CA int.crt -CAkey int.key \
  -CAcreateserial -days 30 -extfile server.ext -out server.crt

# What a server should send: its certificate, then the intermediate.
cat server.crt int.crt > chain.crt
```

A **CSR** (certificate signing request) is what you send to a CA: your public key and the name you want, signed to show you hold the private key. Run `sh make_certs.sh`. The `.key` files are private keys: delete them when you finish, and never trust this root on a real machine.

Save the server as `tls_server.py`:

```python
import socket
import ssl
import sys

certfile = sys.argv[1] if len(sys.argv) > 1 else "chain.crt"

context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(certfile, "server.key")

with socket.create_server(("127.0.0.1", 9153)) as listener:
    print("serving", certfile, flush=True)
    while True:
        raw, _ = listener.accept()
        try:
            with context.wrap_socket(raw, server_side=True) as conn:
                conn.recv(100)
                conn.sendall(b"hello over TLS")
        except OSError:                  # the client refused us
            print("a handshake failed", flush=True)
```

And the client as `tls_client.py`. It connects three times: correctly, asking for the wrong name, and without trusting our root.

```python
import socket
import ssl
import time

ADDRESS = ("127.0.0.1", 9153)

def connect(label, name="localhost", trust="root.crt"):
    context = ssl.create_default_context(cafile=trust)
    try:
        with socket.create_connection(ADDRESS, timeout=5) as raw:
            with context.wrap_socket(raw, server_hostname=name) as conn:
                conn.sendall(b"hi")
                print(f"{label}: OK, {conn.recv(100).decode()}")
                show(conn)
    except ssl.SSLCertVerificationError as error:
        print(f"{label}: REFUSED, {error.verify_message}")

def show(conn):
    cert = conn.getpeercert()
    ends = ssl.cert_time_to_seconds(cert["notAfter"])
    print("   version:  ", conn.version())
    print("   cipher:   ", conn.cipher()[0])
    print("   issuer:   ", cert["issuer"][0][0][1])
    print("   names:    ", [v for k, v in cert["subjectAltName"]])
    print(f"   days left: {(ends - time.time()) / 86400:.1f}")

connect("right name, trusted root")
connect("wrong name", name="shop.example")
connect("root not trusted", trust=None)
```

`create_default_context` is the important line: it turns on certificate and name checking. Run `python tls_server.py` in one terminal and `python tls_client.py` in another:

```text
right name, trusted root: OK, hello over TLS
   version:   TLSv1.3
   cipher:    TLS_AES_256_GCM_SHA384
   issuer:    Course Intermediate
   names:     ['localhost']
   days left: 30.0
wrong name: REFUSED, Hostname mismatch, certificate is not valid for 'shop.example'.
root not trusted: REFUSED, unable to get local issuer certificate
```

The cipher name says what protects the data: AES-GCM with a 256-bit key, and SHA-384 as the hash.

### See it expire

You cannot wait 30 days, but `openssl verify` can be told what time it is. These two commands check the certificate now, and as if 31 days had passed:

```bash
openssl verify -CAfile root.crt -untrusted int.crt server.crt
openssl verify -CAfile root.crt -untrusted int.crt \
  -attime $(($(date +%s) + 31*86400)) server.crt
```

```text
server.crt: OK
CN=localhost
error 10 at 0 depth lookup: certificate has expired
error server.crt: verification failed
```

The same bytes, the same signatures, and the answer changes because the clock did. (`-untrusted` means "here is an intermediate you may use, but do not trust it for its own sake".)

### See a session resumed

Save as `resume.py`, keep the server running, and run it:

```python
import socket
import ssl

context = ssl.create_default_context(cafile="root.crt")

def connect(session=None):
    address = ("127.0.0.1", 9153)
    with socket.create_connection(address, timeout=5) as raw:
        with context.wrap_socket(raw, server_hostname="localhost",
                                 session=session) as conn:
            conn.sendall(b"hi")
            conn.recv(100)       # the server's ticket arrives by now
            print("resumed:", conn.session_reused)
            return conn.session

ticket = connect()
connect(ticket)
```

```text
resumed: False
resumed: True
```

Python's `ssl` module can resume a session but does not send early data.

## Worked example: it works in the browser and fails from the server

A team installs a new certificate. The site loads in everyone's browser. An hour later, the partner whose server calls their API reports every call failing with `unable to get local issuer certificate`.

Reason from the error. "Local issuer" means: the client holds a certificate and cannot find the certificate of whoever signed it. The possible causes are that the root is not trusted, or that a link in the chain is missing.

The CA is a well-known one, so the root is probably trusted. That points to the intermediate. Check what the server sends, with `openssl s_client -connect host:443 -servername host`: if the chain shows only entry `0`, the server is sending the leaf alone.

Why did browsers work? Some browsers can find a missing intermediate anyway, from a cache of ones seen before or by downloading it from an address written in the certificate. Many HTTP libraries do neither. So the mistake hides from the people most likely to test it.

You can reproduce it with the programs above. Restart the server with `python tls_server.py server.crt`, which leaves out the intermediate, and run the client:

```text
right name, trusted root: REFUSED, unable to get local issuer certificate
wrong name: REFUSED, unable to get local issuer certificate
root not trusted: REFUSED, unable to get local issuer certificate
```

Even the correct client now refuses. The fix is on the server: configure the **full chain** file. The fix that must *not* be applied is on the client: turning verification off (`verify=False` and its relatives). That removes authentication, and with it the protection against a man in the middle.

## Trade-offs

| Decision | One side | The other side |
|---|---|---|
| Terminate at the edge, or all the way to the application | One place for certificates; the proxy can route on content | Encrypted on every hop; more certificates to issue and renew |
| 0-RTT on or off | A round trip saved for returning clients | Replay risk, which your application must handle |
| Short or long certificate lifetime | A stolen key dies soon; renewal is exercised often | Automation must work, and the CA must be reachable |
| Wildcard or one certificate per name | One to manage for every subdomain | One stolen key impersonates them all |
| Public CA or your own | Trusted everywhere with no setup | Your own CA can name internal services and demand client certificates, and you must guard its key and distribute its root |

**What TLS costs.** A round trip on each new connection, which [connection reuse](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md) spreads over many requests, and some processor time, mostly in the handshake's signature and key exchange. Encrypting the data itself is cheap on modern hardware. If TLS looks expensive in your system, check first whether you are opening a new connection for every request.

## In real systems

**Short lifetimes are forcing automation.** The timeline above is the industry deciding that certificates must be renewed by machines. Let's Encrypt's [announcement](https://letsencrypt.org/2025/12/02/from-90-to-45) warns that renewal on a fixed 60-day interval will stop being safe once certificates last 45 days.

**Revocation is changing too.** The online protocol for asking a CA "is this certificate revoked?" (OCSP) told the CA which sites each visitor was looking at. Let's Encrypt [switched its OCSP service off in 2025](https://letsencrypt.org/2025/08/06/ocsp-service-has-reached-end-of-life), citing privacy and the cost of running it, and publishes revocation lists only.

The protocol itself is specified in [RFC 9846](https://www.rfc-editor.org/rfc/rfc9846), which in 2026 replaced RFC 8446, the original description of TLS 1.3. Certificate checking is in [RFC 5280](https://www.rfc-editor.org/rfc/rfc5280) and [RFC 9525](https://www.rfc-editor.org/rfc/rfc9525).

## Common mistakes

**Turning verification off to make an error go away.** The connection is still encrypted, to whoever answered.

**Believing HTTPS hides which site you visit.** The server name is normally visible at the start of the handshake, and the IP address always is.

**Believing the padlock means the site is honest.** It means the name and the channel are what they claim.

**Committing private keys to a repository.** Treat the key as a password for your name. If it leaks, replace the certificate and ask the CA to revoke the old one.

**Renewing without reloading.** The new file is on disk, the old certificate is still in memory, and it expires on schedule.

**Hard-coding one certificate in a client** ("pinning") without a plan. When the server renews, the client breaks.

**Forgetting clocks.** A machine whose clock is far off sees valid certificates as expired or not yet valid.

## Exercises

### 1. Which tool?

For each need, name the tool: (a) check that a downloaded file matches the one published on a trusted page; (b) two of your own services, sharing a secret, want to detect altered messages; (c) a stranger must be able to check that a software release came from you; (d) encrypt a large file between two machines that already share a key.

<details><summary>Solution</summary>

- (a) A **hash**. The trust comes from the page that publishes it: an attacker who can change both the file and the page defeats it.
- (b) A **MAC**, or authenticated encryption if the content should also be private.
- (c) A **digital signature**. A MAC would require giving the stranger your key, which would let them forge releases.
- (d) **Symmetric** authenticated encryption. Public-key encryption is far too slow for this and unnecessary.

</details>

### 2. What can the attacker do?

An attacker copies your server's certificate, but not its private key, and tricks a victim's traffic into reaching the attacker's machine. Where does the handshake fail?

<details><summary>Solution</summary>

At **CertificateVerify**. The attacker can send the certificate, since it is public, but cannot produce a signature over this handshake without the private key. The client's check fails and it closes the connection before any request is sent.

</details>

### 3. Move the point of trust

Using the files from this chapter, make the client trust `int.crt` and not `root.crt`, by calling `connect` with `trust="int.crt"`. Predict the result, then try it.

<details><summary>Solution</summary>

With Python 3.13 the connection **succeeds**. The client is willing to end the chain at any certificate you have told it to trust, even one that does not sign itself (the flag is `VERIFY_X509_PARTIAL_CHAIN`, on by default since 3.13). Older Python versions, and other libraries with other settings, insist on reaching a self-signed root and refuse.

Two lessons. "Trusted" means whatever is in this client's trust store, nothing more. And two clients can disagree about the same server, so test with the clients your users actually have.

</details>

### 4. Plan the renewals

You have 40 services with 90-day certificates renewed by a script 10 days before expiry. The lifetime is about to drop to 45 days. What do you change?

<details><summary>Solution</summary>

"10 days before expiry" still works arithmetically, but it gives little time: a failure on a Friday before a holiday leaves days to notice and fix. Renew at about two thirds of the lifetime, day 30 of 45, which leaves 15 days, and retry daily. Better, let an ACME client that asks the CA when to renew decide.

Then check the rest of the loop: that new certificates are loaded without a manual restart, that an external check alerts on days remaining for all 40, and that the inventory really has 40 and not 43. Spread the renewal times, so 40 services do not all ask the CA, or restart, at the same moment.

</details>

### 5. Decide about 0-RTT

A news site with an API wants 0-RTT. Its API includes `GET /articles/7`, `GET /articles/7/like?add=1` and `POST /comments`. What do you allow?

<details><summary>Solution</summary>

`GET /articles/7` only reads: it can be allowed.

`POST /comments` must not be: a replay posts the comment again.

The "like" request is the trap. It is a `GET`, so a rule of "allow GET in early data" would let replays add likes. The real fix is to make it a `POST`, because a `GET` that changes data is wrong anyway. Until then, exclude it, or have the server answer `425 Too Early`.

</details>

## Check your understanding

```quiz
? A server's certificate is public, and anyone can copy it. What stops a copy from being used to impersonate the server?
+ The handshake demands a signature that needs the private key :: Yes. CertificateVerify signs this particular handshake, which a copied certificate cannot do.
- The certificate is encrypted, so a copy cannot be read by anyone else :: Certificates are not secret. In TLS 1.3 it is encrypted in transit, but every client that connects receives it.
- The certificate is tied to the server's IP address, which the attacker does not have :: Certificates normally name domain names, and the whole threat is an attacker who has taken over the path.
- The CA checks each new connection and rejects copies of its certificates :: The CA signs once and takes no part in your connections.
! What can the real server do that the holder of a copy cannot?
@ certificates

? An attacker recorded months of TLS 1.3 traffic and has now stolen the server's private key. What can they do with it?
% Scenario
- Decrypt all the recorded traffic, because it was encrypted to that key :: In TLS 1.3 the key is not used to encrypt data or secrets. It only signs.
- Decrypt only the handshakes, and from them recover each session key :: The session keys come from a key exchange whose private values were discarded.
+ Impersonate the server from now on, but not read the recordings :: Right. That is forward secrecy. Replace and revoke the certificate at once.
- Nothing at all, because TLS 1.3 keys are useless once stolen :: A stolen key is serious: with the certificate, it lets the thief pose as the server.
@ forward secrecy

? A client uses 0-RTT for `POST /orders`. Some customers find duplicate orders, though their app sent each one once. What is the likeliest TLS-level explanation?
% Debugging
- The session ticket expired, so the order was processed twice :: An expired ticket is rejected and leads to a normal handshake.
+ Early data can be copied and sent again, and the server accepted it twice :: Yes. Early data has no built-in replay protection, so unsafe requests do not belong in it.
- Forward secrecy caused the server to decrypt the order twice :: Forward secrecy is about what a stolen key reveals. It does not duplicate requests.
- The certificate was renewed between the two copies :: Renewal changes which certificate is presented, not how often a request is run.
@ 0-RTT

? A service works from laptops, but a backend calling it fails with "unable to get local issuer certificate". The certificate comes from a well-known CA. What do you check first?
% Debugging
- Whether the certificate has expired :: An expired certificate gives a different error, and browsers would reject it too.
- Whether the backend resolves the name to the right IP address :: A wrong address would more likely give a connection failure or a name mismatch.
- Whether the backend can switch certificate verification off :: That hides the fault and removes the protection against impostors.
+ Whether the server sends the intermediate certificate :: Right. Browsers may fill the gap themselves; many libraries do not.
! Which link in the chain must the client be given by the server?
@ chain of trust

? Why does TLS use a symmetric cipher for the data and public keys only at the start?
- Because public-key methods can only be used once per key pair :: A certificate's key signs many handshakes.
- Because symmetric keys never need to be agreed in advance :: Agreeing on them is precisely the problem the handshake solves.
+ Public-key operations are far slower, and only needed to agree keys and prove identity :: Yes. Once both sides share a key, the fast method does the heavy work.
- Because a symmetric cipher also proves the server's identity to any observer :: A shared key proves nothing to outsiders, since either holder could have produced the data.
@ encryption

? Why can a signature convince a third party of who wrote a message, when a MAC cannot?
+ Only one party holds the signing key, while a MAC key is shared by the checker :: Right. Whoever can verify a MAC could also have created it.
- A signature is longer than a MAC, so it is harder to guess :: Length is not what separates them.
- A MAC only detects accidental damage, not deliberate changes :: A MAC does detect deliberate changes by anyone without the key.
- A signature hides the message, and a MAC does not :: Neither one hides anything. Encryption does that.
@ signatures

? Your certificate renewal job reports success every time, yet one morning the certificate served to users has expired. Design the check that would have caught it, and name two ways this can happen.
% Design challenge
! Is a renewed file the same as a served certificate?
= Check **from outside**: connect to each public name the way a client does, read the certificate that is actually served (and its chain), and alert when the days left fall below a threshold, well before zero.

Ways it happens: the new file was written but the **server never reloaded** it; the job renewed a different file, name or machine from the one that serves traffic (one server of several, or a load balancer that keeps its own copy); or an intermediate expired or is missing while the leaf is fine.
@ expiry and renewal
```

## Summary

- TLS provides **confidentiality, integrity and authentication**. Encryption without authentication protects nothing.
- **Symmetric** encryption carries the data. A **key exchange** creates the shared secret. **Signatures** prove identity. **Hashes and MACs** detect change.
- A **certificate** binds a name to a public key and is signed by a **CA**. Clients follow the **chain** to a root they already trust, and check dates and names.
- The TLS 1.3 handshake takes **one round trip**, and the server's signature over it is what proves who it is.
- Fresh key exchange per connection gives **forward secrecy**. **Resumption** saves work; **0-RTT** saves a round trip and allows **replay**.
- Certificates **expire**, sooner every year. Automate renewal, reload, and watch what is actually served.

You now know the whole price of a new connection: a TCP handshake, then a TLS handshake, with certificates to verify, before one byte of your request moves. Paying that once and using the connection many times is the obvious move. It raises its own questions: how many connections to keep, what to do when they run out, and how long to wait when the other side says nothing. That is [the next chapter](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can say which of confidentiality, integrity and authentication each cryptographic tool provides
I can explain why encryption alone does not protect against an impostor
I can draw the chain from a root to a server certificate and list what the client checks
I can walk through the TLS 1.3 handshake and say what an observer still sees
I can explain forward secrecy to someone who thinks a stolen key reveals everything
I can say which requests may be sent as early data, and why
I built the certificate chain and produced a name, trust and expiry error
I can describe a renewal setup that would not let a certificate expire unnoticed
```
