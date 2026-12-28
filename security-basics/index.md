# Security Fundamentals and Encryption

> Model the threats to a small design, repair SQL injection, XSS and broken access control, and manage keys with envelope encryption and rotation.

Source: https://sanoy24.github.io/system-design-academy-site/security-basics/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Encryption does not stop somebody from asking for a stranger's order. For every request, check whether this user may touch this object.

A print shop lets customers upload photos and order them on mugs and posters. The team did what "secure" usually means to people. Every connection uses [TLS](https://sanoy24.github.io/system-design-academy-site/tls/index.md). The disks are encrypted. The database password is long and random.

Then a customer changes one number in an address, from `/orders/101` to `/orders/103`, and reads a stranger's order. Another types a quote mark into the search box and receives the list of all users. Neither attack broke any encryption. TLS delivered both requests safely, and the encrypted disk handed the data to the database, which handed it to the application, which handed it to the attacker.

Security is not one feature that a system has or lacks. It is a set of answers to three questions: **what are we protecting, from whom, and which control stops which attack?** This chapter is about answering them before someone else does.

## What you will learn

By the end of this chapter you should be able to:

- Run a threat model of a small design with a data flow diagram, trust boundaries and STRIDE.
- Apply least privilege, defence in depth, secure defaults and zero trust, and say what each costs.
- Recognise and repair SQL injection, cross-site scripting, broken access control and server-side request forgery.
- Say what each layer of encryption stops and, more important, what it does not.
- Design key management with envelope encryption, rotation and crypto-shredding.
- Handle secrets so that they can be changed without an outage, and solve the problem of the first secret.

You need [TLS](https://sanoy24.github.io/system-design-academy-site/tls/index.md) for hashes, MACs, signatures and certificates, and [REST APIs](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md) for how requests address data.

## An everyday comparison

A small medical clinic protects patient files. The front door has a lock. The records room has a second lock, and fewer people hold that key. The receptionist can see appointment times but not diagnoses. Visitors sign a book. The safe holding the spare keys is not opened with a key that is stored inside the safe.

Nobody there asks "is the clinic secure?" They ask who could get at which file, and how they would know afterwards.

The comparison is weak in two ways. A burglar must stand at your door, but an attacker on a network can be anywhere, and can try a million doors with a program while asleep. And a stolen paper file is gone, so you notice. Copied data is still there, so you may not.

## The words

Security work rests on three goals, often called the **CIA triad**:

| Goal | Meaning | Broken when |
|---|---|---|
| **Confidentiality** | Only the right people can read it | A stranger reads your order |
| **Integrity** | Only the right people can change it, and changes are detectable | A price is altered |
| **Availability** | It is there when needed | A flood of requests stops the shop |

The three pull against each other. A system switched off is perfectly confidential and useless. A key kept in one place is confidential and, if lost, takes availability with it.

Four more words keep discussions precise:

- An **asset** is anything worth protecting: customer photos, order history, the payment provider's API key, the ability to take orders at all.
- A **threat** is something bad that could happen to an asset: a stranger reads another customer's photos.
- A **vulnerability** is a weakness that lets a threat happen: the photo link has no ownership check.
- A **risk** combines how likely the threat is with how much it would hurt. A **control** is what you add to lower one or the other.

Without the word risk, every threat looks equally urgent. An example with rough scores from 1 to 3, chosen for illustration:

| Threat | Likelihood | Impact | Score |
|---|---|---|---|
| Changing the order number shows other orders | 3 (anyone can try) | 3 | 9 |
| Thief takes a server from the data centre | 1 | 3 | 3 |
| Marketing page is defaced | 2 | 1 | 2 |

The scores are not measurements. They force a team to say why one item comes before another. A team that spends a month on the second row and ignores the first has bought very little.

## Threat modelling

**Threat modelling** is thinking through what can go wrong with a design before attackers do. The [Threat Modeling Manifesto](https://www.threatmodelingmanifesto.org/) puts it as four questions:

1. What are we working on?
2. What can go wrong?
3. What are we going to do about it?
4. Did we do a good enough job?

It needs no special tool. A whiteboard, an hour and the people who build the system are enough. Do it when a design changes, because that is when a fix is a line in a document and not a migration.

### Question 1: draw the data flows

A **data flow diagram** shows the people and outside systems, the processes, the data stores, and the arrows along which data moves. A **trust boundary** is a line across which the level of trust changes: from the public internet into your servers, or from your code to someone else's. Data arriving across a boundary may be hostile and must be checked by the receiving side.

Here is the print shop. A customer may upload a photo, or give a web address for the shop to fetch it from.

```mermaid
flowchart TB
  C[Customer browser]
  S[Staff browser]
  subgraph OURS[Our network]
    API[Shop API]
    IMP[Photo importer]
    DB[(Orders database)]
    OBJ[(Photo storage)]
  end
  X[Any web server]
  P[Payment provider]
  C --> API
  S --> API
  API --> DB
  API --> OBJ
  API --> IMP
  IMP --> OBJ
  IMP --> X
  API --> P
  C --> P
```

Read it from the top.

1. Customers and staff send requests to the shop API. Both arrows cross the trust boundary into our network.
2. The API reads and writes orders in the database, and photos in storage.
3. For a photo given as an address, the API asks the importer to fetch it.
4. The importer calls **any web server a customer names** and saves what comes back. This arrow leaves our network, to a destination the customer chose.
5. The payment provider is a second company with its own boundary. The browser sends card details straight to it and gets back a stand-in value, a **token**. The API uses that token to ask for the charge, so card numbers never enter our network.

Just drawing step 4 usually produces the question "what if the customer gives an address inside our own network?" That is a real attack, covered below.

### Question 2: STRIDE

The second question is too open to answer well. **STRIDE** is a memory aid from Microsoft with [six categories of threat](https://learn.microsoft.com/en-us/azure/security/develop/threat-modeling-tool-threats). Walk along each arrow and box and ask about each letter.

| Letter | Threat | Goal it attacks | Typical control |
|---|---|---|---|
| **S**poofing | Pretending to be someone else | Authenticity | Logins, service identity |
| **T**ampering | Changing data | Integrity | Access checks, MACs, signatures |
| **R**epudiation | Denying an action, with no proof either way | Accountability | Audit logs |
| **I**nformation disclosure | Reading what you should not | Confidentiality | Access checks, encryption |
| **D**enial of service | Stopping others from using it | Availability | Limits, capacity |
| **E**levation of privilege | Gaining rights you were not given | Authorisation | Least privilege, validation |

STRIDE is a prompt, not a proof. It will not find a threat nobody can imagine, and it says nothing about business tricks such as using one coupon a thousand times ([abuse prevention](https://sanoy24.github.io/system-design-academy-site/abuse-ddos/index.md) covers those).

### Questions 3 and 4

For each threat choose one of four responses: **reduce** it with a control, **remove** it by dropping the feature, **transfer** it (let the payment provider handle card numbers, so you never store them), or **accept** it, in writing, with a name next to it. For question 4, check that each control exists and has a test, and look again when the design changes. The [worked example](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md#worked-example) does this for the print shop.

## Four design principles

Controls fail: code has bugs and people make mistakes. These principles decide how much damage a failure does.

**Least privilege.** Every user, service and key gets only the rights its job needs. The importer writes photos, so it gets write access to the photo store and no access to the orders database. When someone takes control of the importer, they get what the importer had. The cost is more accounts and policies to maintain, and teams that are tempted to grant everything "for now".

**Defence in depth.** Use several independent layers, so that one failure is not a breach. For injection, that is parameterised queries, then a database account without rights to the users table, then an alert on unusual queries. Layers that share a cause are not independent: two checks in the same function fail together.

**Secure defaults.** The system should be safe when nobody has configured anything. Saltzer and Schroeder wrote the rule in the 1970s as [fail-safe defaults](https://www.cs.virginia.edu/~evans/cs551/saltzer/): "Base access decisions on permission rather than exclusion." A new endpoint should be closed until someone opens it. A forgotten rule then shows up as a complaint, not as a silent hole.

**Zero trust.** An older design trusted everything inside the company network, so one infected laptop could reach every server. NIST describes [zero trust](https://csrc.nist.gov/pubs/sp/800/207/final) as assuming "there is no implicit trust granted to assets or user accounts based solely on their physical or network location". Every request is authenticated and authorised, wherever it comes from. In practice that means [service identity and mutual TLS](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md) between services. Network walls are still useful as one layer. They are no longer the reason to trust a request.

## The flaws that matter most

The OWASP Top 10 is a widely used awareness list for web applications. The current edition is [2025](https://top10.owasp.org/2025/):

1. Broken Access Control
2. Security Misconfiguration
3. Software Supply Chain Failures
4. Cryptographic Failures
5. Injection
6. Insecure Design
7. Authentication Failures
8. Software or Data Integrity Failures
9. Security Logging and Alerting Failures
10. Mishandling of Exceptional Conditions

It is a list of categories for raising awareness, not a complete checklist. Four flaws deserve a close look.

### Injection

**Injection** happens when input that should be data is read as part of a command. Gluing a user's text into an SQL string is the classic case: a quote mark ends the text early, and the rest is run as SQL.

The repair is a **parameterised query** (also called a prepared statement). The SQL goes to the database with placeholders, and the values travel separately. The database has already decided what the command is before it sees the value, so the value cannot change it. Cleaning or escaping strings by hand is not a replacement: OWASP [strongly discourages](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html) relying on it.

A parameter can stand only for a value. It cannot stand for a table name, a column name or `ASC`. For those, map the user's choice to a short list of strings that you wrote yourself. The same pattern of mixing data with commands appears with shell commands, and the same repair applies: pass arguments as a list and do not build a command line.

### Cross-site scripting

**Cross-site scripting** (XSS) is injection into a web page. A comment containing a `<script>` tag or `<img src=x onerror=...>` is stored, then shown to other visitors, and their browsers run it **as your site**. It can read what is on the page and send requests with the victim's session.

The controls, in order:

- **Encode output for the place it lands.** In HTML text, `<` must become `&lt;`. Template engines [commonly do this for you](https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/XSS). The risk returns through escape hatches that insert raw HTML, such as assigning user text to `innerHTML`. Use `textContent` for text.
- **Sanitise** when users must be allowed some HTML, with a maintained library.
- **Content Security Policy** (CSP), a response header that tells the browser which scripts may run. It is a second layer, not the repair.

A cookie marked `HttpOnly` cannot be read by scripts, but the browser [still sends it with requests that a script starts](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie). So it stops the theft of that cookie, not the misuse of the session while the page is open. [Authentication](https://sanoy24.github.io/system-design-academy-site/auth/index.md) returns to this.

### Broken access control

This is first on the OWASP list. The server knows **who** you are and does not check **what you may touch**. The print shop's `/orders/103` is the textbook form: the user is signed in, the query is safely parameterised, and nothing asks whether order 103 belongs to them.

The repair is a check on the server, on every request, against the object itself: does this user own this order, or have a role that may see it? Hiding a button in the page is not a control, because anyone can send the request directly. Random identifiers make guessing harder, but addresses leak into logs, emails and screenshots, so they do not replace the check. OWASP's advice is to [deny by default](https://top10.owasp.org/2025/A01_2025-Broken_Access_Control/) except for public resources. [Authentication and authorization](https://sanoy24.github.io/system-design-academy-site/auth/index.md) designs these checks.

### Server-side request forgery

The print shop's importer fetches any address a customer gives. **Server-side request forgery** (SSRF) is making a server send a request for you, to a place you could not reach yourself: an admin page that listens only inside the network, a database, or the cloud **metadata service**.

That last one is the famous target. On many cloud platforms a virtual machine can ask a special address, `169.254.169.254` on AWS, for information about itself, including **temporary credentials** for the cloud permissions given to the machine. The address is reachable only from the machine. A server that fetches customer addresses is on the machine.

AWS has [two versions of this service](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-instance-metadata-service.html). IMDSv1 answers a plain GET. IMDSv2 requires first a PUT request that returns a session token, then GETs carrying that token in a header. A simple "fetch this address" flaw can make a GET but usually cannot send a PUT or choose headers. AWS also rejects the PUT if it carries an `X-Forwarded-For` header, which many proxies add, and by default the token reply is allowed only one network hop. IMDSv2 narrows the attack; it does not remove SSRF. Make sure instances are [set to require tokens](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-instance-metadata-options.html), because an instance that accepts both versions is still open to a plain GET.

For the fetch itself, [OWASP advises](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html):

- If the possible destinations are known, allow only those.
- If any public address must work, resolve the name, refuse private, loopback and link-local addresses, and **connect to the address you checked**. Checking the name and then letting the HTTP library resolve it again lets an attacker's DNS server answer differently the second time (**DNS rebinding**).
- Do not follow redirects automatically, or check each hop in the same way.
- Put the importer where the network refuses its traffic to internal hosts, and give it no cloud permissions beyond writing photos.

## Encryption: what each layer stops

Keep three operations apart, because confusing them causes real breaches.

| Operation | Needs a key? | Reversible? | Used for |
|---|---|---|---|
| **Encoding** (base64) | No | Yes, by anyone | Putting bytes into text |
| **Hashing** | No | No | Detecting change, fingerprints |
| **Encryption** | Yes | Yes, with the key | Keeping content secret |

Base64 is not encryption. A hash is not encryption either: nothing can decrypt it. And a fast hash is the wrong tool for passwords, which need the slow methods in [authentication](https://sanoy24.github.io/system-design-academy-site/auth/index.md). [TLS](https://sanoy24.github.io/system-design-academy-site/tls/index.md#the-tools) explains hashes, MACs and authenticated encryption.

**Encryption in transit** protects data on the network, which [TLS](https://sanoy24.github.io/system-design-academy-site/tls/index.md) does. It stops reading and altering on the way. It does nothing once the data arrives.

**Encryption at rest** protects stored data, and it matters very much **at which layer**, because each layer decrypts for everyone above it.

```mermaid
flowchart TB
  APP["Application: field encryption here"]
  DB["Database: database encryption here"]
  OS["Operating system: volume encryption here"]
  D[("Disk")]
  APP --> DB --> OS --> D
```

Follow a value downwards. Where it is encrypted, everything **below** sees only scrambled bytes, and everything **above** sees the real value.

1. Encrypt at the volume or disk, and the operating system, the database and every query see plain data.
2. Encrypt inside the database (whole database, or files), and the operating system and backups of the files see ciphertext, but any database login still reads plain rows.
3. Encrypt in the application before sending, and the database itself never sees the value.

| Layer | Stops | Does not stop |
|---|---|---|
| Disk or volume | A stolen disk or server; a discarded drive | A stolen database login, injection, an admin on the running machine |
| Database files | Copying the data files or file backups | Anyone who can run queries |
| Field, in the application | A stolen database login, database admins, dumps | Anyone who controls the application or can use its key |

The first row is the most misunderstood. PostgreSQL's documentation says of disk encryption that it [does not protect against attacks while the file system is mounted](https://www.postgresql.org/docs/current/encryption-options.html), because the operating system then provides an unencrypted view. A running server has its file system mounted all the time. So the sentence *the database is encrypted* can be true and irrelevant to the person who has its password.

Disk encryption is still worth having: it is usually cheap or automatic, and it covers the drive that leaves the building. It just answers one threat.

### What field encryption costs

Field encryption is the strong layer, and it takes features away. With a proper random nonce, the same phone number encrypts to different bytes each time. So the database can no longer:

- Find a row by that value. `WHERE phone = ?` matches nothing.
- Sort by it, search a range or match a prefix.
- Index it usefully, or check that it is unique.
- Join on it.

If you only need exact matches, store beside the ciphertext a **blind index**: an HMAC of the value made with a separate secret key, and index that. Equality works again. The price is that anyone who reads the table can see which rows share a value, and if a value is common or guessable that may reveal a lot. There is no free search over data the database cannot read. Encrypt the few fields that need it (identity numbers, health notes, payment tokens), not the whole row.

Encryption can also run inside the database with functions such as `pgcrypto`, where the client sends the key with the query. Then the key and the clear value are [briefly present on the database server](https://www.postgresql.org/docs/current/encryption-options.html), so a system administrator there is not excluded.

## Keys

Encryption turns the problem of protecting much data into the problem of protecting a small key. If the key sits in the same database, or the same backup, as the data, you have locked the door and taped the key to it.

### Envelope encryption and KMS

A **key management service** (KMS) stores keys and performs operations with them, so that the key itself is not handed out. AWS says its KMS keys [never leave the service unencrypted](https://docs.aws.amazon.com/kms/latest/developerguide/overview.html). You send data in and get a result back, and every call can be permitted, refused and recorded.

Sending every photo to the KMS would be slow and costly. **Envelope encryption** solves this with [two levels of key](https://docs.aws.amazon.com/kms/latest/developerguide/kms-cryptography.html):

```mermaid
flowchart TB
  KMS["KMS: holds the key-encryption key"]
  W["Stored: wrapped data key"]
  C["Stored: encrypted data"]
  KMS -- "wraps and unwraps" --> W
  W -- "unwrapped key decrypts" --> C
```

1. To write, the application gets a fresh **data encryption key** (DEK) and encrypts the data with it locally.
2. The KMS encrypts ("wraps") the DEK with a **key-encryption key** (KEK) that stays inside the KMS.
3. The wrapped DEK is stored next to the data. The clear DEK is thrown away.
4. To read, the application asks the KMS to unwrap the DEK, then decrypts the data.

Stealing the database now yields ciphertext and wrapped keys. The thief also needs permission to call the KMS, which you can withdraw, limit and watch. A thief who takes over the application itself has that permission, so the KMS log and an alert on unusual volume are part of the design.

It also creates a dependency. If the KMS is unreachable, nothing can be decrypted. Applications often keep unwrapped DEKs in memory for a short time, which trades a longer exposure for fewer calls and survival of a brief outage.

### Rotation without re-encrypting everything

**Key rotation** replaces a key with a new one, to limit how much any one key protects and to recover when a key may have leaked. With envelopes, rotating the KEK means rewrapping the small DEKs, or not even that: AWS KMS [keeps the old key material](https://docs.aws.amazon.com/kms/latest/developerguide/rotate-keys.html), uses the new material for new encryption, and picks the right old one to decrypt. Terabytes of data stay where they are.

Be clear about what this does not do. The same page says rotation [does not rotate the data keys](https://docs.aws.amazon.com/kms/latest/developerguide/rotate-keys.html) or re-encrypt any data, and will not mitigate a compromised data key. If a DEK or the data was stolen, rotating the KEK repairs nothing: you must generate new data keys and encrypt that data again, and what was copied stays copied.

### Crypto-shredding

Data is scattered across replicas, backups and [immutable copies](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md) that you deliberately cannot edit. How do you delete one customer? Give each customer their own DEK, and destroy the key. Every copy of their ciphertext becomes unreadable at once. This is **crypto-shredding**.

It works only if every copy of the key is destroyed, including key backups, and every copy of the data was encrypted. Plain copies in logs, caches, search indexes or exports are not affected. The same mechanism is a hazard: AWS warns that after a KMS key is deleted you [can no longer decrypt](https://docs.aws.amazon.com/kms/latest/developerguide/deleting-keys.html) what was encrypted under it, which is why deletion there has a waiting period.

### Nonces: the detail that breaks AES-GCM

[AES-GCM](https://sanoy24.github.io/system-design-academy-site/tls/index.md#mac-and-authenticated-encryption), the usual authenticated cipher, takes a key and a **nonce**, a "number used once", normally 12 bytes, stored beside the ciphertext. It need not be secret. It must never repeat for the same key. RFC 8452 says ciphers like AES-GCM [suffer catastrophic failures of confidentiality and/or integrity](https://www.rfc-editor.org/rfc/rfc8452.txt) when two messages are encrypted with the same key and nonce. So never use a fixed nonce, and beware of counters that restart at zero after a crash or are shared by two copies of a service.

Random nonces avoid coordination, but two random values can collide. NIST therefore [limits a key used with random nonces to 2^32 encryptions](https://nvlpubs.nist.gov/nistpubs/Legacy/SP/nistspecialpublication800-38d.pdf). That is about 4.3 billion. At 1,000 encryptions a second, one key reaches it in under 50 days. Count the KEK's wrappings too. A fresh DEK per object, or per customer with rotation, keeps each key far below the limit. Use a maintained library, and never design your own cipher or mode.

## Secrets

A **secret** is anything that grants access by being known: database passwords, API keys, private keys, signing keys.

### Keep them out of code

A secret in source code is copied to every laptop, build server and fork. Deleting the line does not remove it: version control keeps history. A secret that was ever committed must be **revoked and replaced**, not only removed. Scanners help. GitHub's [push protection](https://docs.github.com/en/code-security/concepts/secret-security/push-protection) blocks a push that contains a detected secret before it reaches the repository. It detects known patterns, so it will miss a home-made password.

The alternative is **injection**: the platform gives the secret to the program when it runs, from a **secrets manager**, a service that stores secrets, controls who may read each and records every read. Delivery by a file in memory or a direct call is better than an environment variable, which OWASP notes [can be exposed](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html) through process listings, child processes, crash dumps and diagnostic logs.

Kubernetes has an object called Secret, and its name misleads. Its values are base64, and the documentation warns that Secrets are [by default, stored unencrypted](https://kubernetes.io/docs/concepts/configuration/secret/) in etcd, the cluster's store. You must [configure encryption at rest](https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/) (the default "identity" provider means none) and restrict who can read Secrets. Anyone allowed to create a Pod in a namespace can also read the Secrets there.

### Short-lived and dynamic credentials

A password that has been the same for three years has been seen by everyone who ever worked nearby. A **dynamic secret** is created on request and expires by itself. HashiCorp Vault can [generate database credentials dynamically](https://developer.hashicorp.com/vault/docs/secrets/databases): each instance gets its own username with a lease. A stolen one dies with the lease, and the database log shows which instance it belonged to. The cost is that the secrets service is now needed for services to start and keep running.

### Rotation with two valid secrets

Changing a shared password in place breaks every running program that still holds the old one. The safe order is **add, spread, remove**:

1. Make the receiver accept the new secret **as well as** the old.
2. Give the new secret to all the users of it, and wait until they have all picked it up.
3. Check that nothing still uses the old one. Then remove it.

Where a system allows only one password per account, use two accounts and alternate. AWS calls this [alternating users rotation](https://docs.aws.amazon.com/secretsmanager/latest/userguide/tutorials_rotation-alternating.html). The same shape works for API keys and signing keys. The [rotation program](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md#rotate-without-an-outage) below shows what each shortcut costs. In an emergency, when a secret is known to be stolen, you may choose to remove it at once and accept the outage.

### The first secret

To fetch secrets from a secrets manager, a program must prove who it is. With what? Another secret, stored where? This is the **secret zero** problem.

The way out is to let the platform vouch for the program. The cloud or cluster already knows which machine or Pod it started, and hands it a short-lived identity credential: a cloud role delivered through the metadata service, a Kubernetes service account token, or a [SPIFFE identity](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md). The secrets manager trusts the platform's signature. No long-lived secret is stored by the application. The trust has moved to the platform, which now needs your strongest protection.

People need a way in as well, and here the circle from [disaster recovery](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md) appears. The secrets manager stores its data in a database. The database password is in the secrets manager. After a full outage neither can start. Look for such loops on purpose and break them: keep a small set of **break-glass** credentials and recovery keys outside the system they recover (a sealed offline copy, split between people), restore them in a test at least as often as you test backups, and raise an alarm whenever one is used.

## Supply chain, audit logs and private data

Most of the code you run was written by others. A **supply chain attack** enters through a dependency, a build tool or a container image. In 2024, [malicious code was found in the released source archives of xz](https://github.com/advisories/GHSA-rxwq-x6h5-x525), a compression library used across Linux (CVE-2024-3094).

Reduce the exposure: use fewer dependencies; record exact versions with a lock file and checksums, so a build gets the same bytes each time; scan for known vulnerabilities and have a way to update quickly; give the build system few secrets; and sign what you build and verify it before running it. [SLSA](https://slsa.dev/spec/v1.0/about) is a framework of levels for showing where an artefact came from and that nobody changed it on the way. Pinning stops silent change, but it also keeps a known hole until someone moves the pin. [Safe delivery](https://sanoy24.github.io/system-design-academy-site/safe-delivery/index.md) covers releases.

An **audit log** records security-relevant actions: who did what, to which object, when, from where, and whether it was allowed. It is the answer to repudiation, and the way you learn the size of a breach. Record logins and failures, permission changes, reads of sensitive data, exports and key use. Send it to a store that the application and its administrators cannot edit or delete from, and alert on it: a log nobody reads detects nothing.

Ordinary logs are a common leak, because they are copied widely and protected weakly. OWASP's [logging advice](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html) is that access tokens, passwords, session identifiers and sensitive personal data should usually not be written directly, but removed, masked or hashed. Watch for the accidental routes: a logged request body, a full URL with a token in it, an exception that prints its arguments. Encode line breaks in logged input too, or a user can forge log lines. [Observability](https://sanoy24.github.io/system-design-academy-site/observability/index.md) covers logging itself.

## Build it

Three small programs. They run only against data they create themselves.

### Injection and access control

Save this as `inject.py`. It uses an in-memory SQLite database.

```python
import sqlite3

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT, secret TEXT);
CREATE TABLE orders(id INTEGER PRIMARY KEY, owner INT, item TEXT,
                    total INT);
INSERT INTO users VALUES (1,'ana','hash-of-ana'),
                         (2,'ben','hash-of-ben');
INSERT INTO orders VALUES (101,1,'mug',12), (102,1,'poster',30),
                          (103,2,'canvas',55);
""")


def search_unsafe(owner, text):
    sql = ("SELECT id, item FROM orders "
           f"WHERE owner = {owner} AND item LIKE '%{text}%'")
    return db.execute(sql).fetchall()


def search_safe(owner, text):
    sql = ("SELECT id, item FROM orders "
           "WHERE owner = ? AND item LIKE ?")
    return db.execute(sql, (owner, f"%{text}%")).fetchall()


attacks = {
    "normal word": "mug",
    "break the filter": "' OR 1=1 --",
    "read another table":
        "zzz' UNION SELECT name, secret FROM users --",
}
print("Signed in as ana (user 1)")
for label, text in attacks.items():
    print(f"\n{label}: {text}")
    print("  unsafe:", search_unsafe(1, text))
    print("  safe:  ", search_safe(1, text))

print("\nA parameter cannot be a column name")
rows = db.execute("SELECT id, total FROM orders ORDER BY ? DESC",
                  ("total",)).fetchall()
print("  ORDER BY ?:", rows)
SORTS = {"price": "total", "number": "id"}


def listing(sort):
    column = SORTS[sort]          # only our own strings reach the SQL
    sql = f"SELECT id, total FROM orders ORDER BY {column} DESC"
    return db.execute(sql).fetchall()


print("  allow-list:", listing("price"))

print("\nParameterised, but no ownership check")


def get_order(order_id):
    return db.execute("SELECT item, total FROM orders WHERE id = ?",
                      (order_id,)).fetchone()


def get_own_order(user, order_id):
    return db.execute("SELECT item, total FROM orders "
                      "WHERE id = ? AND owner = ?",
                      (order_id, user)).fetchone()


print("  ana asks for order 103:", get_order(103))
print("  with the owner in the query:", get_own_order(1, 103))
```

```text
Signed in as ana (user 1)

normal word: mug
  unsafe: [(101, 'mug')]
  safe:   [(101, 'mug')]

break the filter: ' OR 1=1 --
  unsafe: [(101, 'mug'), (102, 'poster'), (103, 'canvas')]
  safe:   []

read another table: zzz' UNION SELECT name, secret FROM users --
  unsafe: [('ana', 'hash-of-ana'), ('ben', 'hash-of-ben')]
  safe:   []

A parameter cannot be a column name
  ORDER BY ?: [(101, 12), (102, 30), (103, 55)]
  allow-list: [(103, 55), (102, 30), (101, 12)]

Parameterised, but no ownership check
  ana asks for order 103: ('canvas', 55)
  with the owner in the query: None
```

Read the second and third attacks. In the unsafe version the quote mark closes the string. `OR 1=1` then makes the condition true for every row, including Ben's, and `--` turns the rest into a comment. `UNION` appends the rows of a completely different table. The safe version searched for those exact characters as text and found nothing.

`ORDER BY ?` raised no error and did not sort by total: the parameter was the constant text `'total'`, the same for every row. This is a quiet bug, not a safe feature.

The last lines are the most important. `get_order` is fully parameterised and still gives Ana Ben's order. **Parameterisation protects the command; it says nothing about permission.**

### Envelope encryption, rotation and shredding

Save this as `envelope.mjs` and run it with `node envelope.mjs`. It uses JavaScript because Python's standard library has no AES. The "KMS" is an object in the same process, so it shows the data flow and none of the protection of a real one.

```js
import {
  createCipheriv, createDecipheriv, randomBytes,
} from 'node:crypto';

function seal(key, text, context) {
  const iv = randomBytes(12);             // new nonce every time
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(context));         // checked, not hidden
  const data = Buffer.concat([c.update(text), c.final()]);
  return { iv, data, tag: c.getAuthTag() };
}

function open(key, box, context) {
  const d = createDecipheriv('aes-256-gcm', key, box.iv,
    { authTagLength: 16 });
  d.setAAD(Buffer.from(context));
  d.setAuthTag(box.tag);
  return Buffer.concat([d.update(box.data), d.final()]);
}

// A toy KMS: master keys stay inside. Callers get wrap and unwrap.
const masters = new Map([['v1', randomBytes(32)]]);
let current = 'v1';
const kms = {
  wrap: (dek, user) => ({
    version: current, box: seal(masters.get(current), dek, user) }),
  unwrap: (w, user) => {
    const key = masters.get(w.version);
    if (!key) throw new Error(`master key ${w.version} destroyed`);
    return open(key, w.box, user);
  },
};

const keys = new Map();       // user -> wrapped data key
const rows = new Map();       // row id -> encrypted address
for (let u = 1; u <= 10; u++) {
  const user = `user${u}`;
  const dek = randomBytes(32);
  keys.set(user, kms.wrap(dek, user));
  for (let n = 1; n <= 100; n++) {
    const id = `${user}/${n}`;
    rows.set(id, { user, box: seal(dek, `${n} Hill Road`, id) });
  }
}

function read(id) {
  const row = rows.get(id);
  const wrapped = keys.get(row.user);
  if (!wrapped) return 'no key';
  try {
    const dek = kms.unwrap(wrapped, row.user);
    return open(dek, row.box, id).toString();
  } catch (e) {
    return e.message.includes('destroyed') ? e.message : 'REJECTED';
  }
}
const readable = () =>
  [...rows.keys()].filter(id => read(id).endsWith('Road')).length;

console.log('rows:', rows.size, ' wrapped keys:', keys.size);
console.log('read user3/7:', read('user3/7'));

const backup = new Map(keys);             // last night's key table
const before = rows.get('user1/1').box.data.toString('hex');
masters.set('v2', randomBytes(32));
current = 'v2';
for (const [user, w] of keys) {
  keys.set(user, kms.wrap(kms.unwrap(w, user), user));
}
console.log('\nrotated master key: rewrapped', keys.size, 'keys');
console.log('rows rewritten:',
  before === rows.get('user1/1').box.data.toString('hex') ? 0 : 1);
console.log('readable rows:', readable());

const good = rows.get('user2/1').box;
rows.get('user2/1').box = rows.get('user2/2').box;
console.log('\nciphertext moved to another row:', read('user2/1'));
const bent = Buffer.from(good.data);
bent[0] ^= 1;
rows.get('user2/1').box = { ...good, data: bent };
console.log('one bit flipped:', read('user2/1'));
rows.get('user2/1').box = good;

keys.delete('user3');
console.log('\nshredded user3, readable rows:', readable());
keys.set('user3', backup.get('user3'));
console.log('old key table restored:', read('user3/7'));
masters.delete('v1');
console.log('after destroying v1:', read('user3/7'));
```

```text
rows: 1000  wrapped keys: 10
read user3/7: 7 Hill Road

rotated master key: rewrapped 10 keys
rows rewritten: 0
readable rows: 1000

ciphertext moved to another row: REJECTED
one bit flipped: REJECTED

shredded user3, readable rows: 900
old key table restored: 7 Hill Road
after destroying v1: master key v1 destroyed
```

- Rotating the master key rewrapped 10 small keys and rewrote none of the 1,000 rows.
- The **context** passed to `setAAD` binds each ciphertext to its row. The cipher does not hide it but refuses to decrypt if it differs. Without it, an attacker with write access could copy one customer's encrypted address into their own record and have the application decrypt it for them.
- Deleting one wrapped key made exactly that user's 100 rows unreadable.
- Restoring last night's key table **undid the deletion**. The shred became real only when the old master key, which the backup depends on, was destroyed. Plan how long key backups live, and remember that destroying a master key destroys **everyone's** access to what only it can unwrap. Here all other users were safe because they had been rewrapped with v2.

### Rotate without an outage

Save this as `rotate.py`. It simulates eight instances that reread the password at different moments.

```python
# Eight app instances share a database password. Each one rereads
# the secret store on its own schedule.
RELOAD = [1, 3, 4, 6, 8, 9, 11, 14]    # seconds after the change


def run(plan):
    """plan(t) gives the passwords the database accepts, and the one
    the secret store hands out, at second t."""
    failed = 0
    holding = ["old"] * len(RELOAD)
    for t in range(30):
        accepted, stored = plan(t)
        for i, reload_at in enumerate(RELOAD):
            if t == reload_at:
                holding[i] = stored
            if holding[i] not in accepted:      # one request a second
                failed += 1
    return failed


def replace_in_place(t):
    return {"new"}, "new"


def two_valid(retire_at):
    def plan(t):
        accepted = {"old", "new"} if t < retire_at else {"new"}
        return accepted, "new"
    return plan


def store_first(t):
    # The store changes before the database accepts the new password.
    return ({"old"} if t < 5 else {"old", "new"}), "new"


total = 30 * len(RELOAD)
for label, plan in [
        ("replace the password", replace_in_place),
        ("store updated before database", store_first),
        ("two valid, old removed at 10 s", two_valid(10)),
        ("two valid, old removed at 20 s", two_valid(20))]:
    print(f"{label:32} {run(plan):3} of {total} requests failed")
```

```text
replace the password              56 of 240 requests failed
store updated before database      7 of 240 requests failed
two valid, old removed at 10 s     5 of 240 requests failed
two valid, old removed at 20 s     0 of 240 requests failed
```

Replacing the password fails every instance until it reloads. Updating the store first fails the instances that reload **before** the database accepts the new value. Two valid passwords still fail if the old one is removed while the two slowest instances hold it. Only the last row is safe, and what made it safe was waiting longer than the slowest reload. In a real system do not guess that time: look at which credential connections are actually using before you remove one.

## Worked example

The team now applies STRIDE to the print shop's diagram. They do not try to fill every cell. They walk the arrows that cross a boundary first.

**Customer to shop API.**

- Spoofing: someone logs in as another customer with a leaked password. Control: the login design in [authentication](https://sanoy24.github.io/system-design-academy-site/auth/index.md).
- Information disclosure: the order number is changed. Control: an ownership check in the query, and a test that asks for another user's order and expects a refusal.
- Injection through search (tampering and disclosure). Control: parameterised queries, and a database account for the API without rights to change the schema.
- Repudiation: "I never ordered 500 mugs." Control: an audit record of the order with time, account and address.
- Denial of service: huge uploads fill the disk. Control: a size limit and a [rate limit](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md).

**Importer to any web server.**

- SSRF to the metadata service or an internal host. Controls: the address checks above, a network rule with no route to internal hosts, and a cloud role that can only write to the photo bucket.
- Elevation: a crafted image exploits a bug in the image library. Controls: keep the library current, run the importer as an unprivileged user in its own container, give it no database access.

**Stores.**

- A leaked database dump exposes home addresses. Control: field encryption for addresses with envelope keys. The team notes the cost: support staff can no longer search by street. They accept it, since support searches by order number.
- A stolen disk. Control: the cloud provider's volume encryption, switched on.

**Payment provider.** Card numbers go from the browser to the provider and never touch the shop. The risk of storing them is removed, not reduced. The provider's API key goes in the secrets manager, and the shop checks a [MAC or signature](https://sanoy24.github.io/system-design-academy-site/tls/index.md#mac-and-authenticated-encryption) on each [webhook](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md) the provider calls back with, or anyone could claim an order was paid.

Then they rank, using the same rough scoring:

| Work item | Score | Decision |
|---|---|---|
| Ownership checks on orders and photos | 9 | This week |
| Importer address checks and narrow role | 6 | Before import launches |
| Field encryption for addresses | 4 | This quarter |
| Attacker inside the cloud provider | 2 | Accept, written down |

**Did we do a good enough job?** Each "this week" item has a test that tries the attack. The list is reviewed when the diagram changes, for example when a partner is given an API, which adds a new boundary.

## Trade-offs

| Choice | Gains | Pays with | Suits |
|---|---|---|---|
| Volume encryption only | Free or nearly so, no code | Nothing against logins or injection | A baseline everywhere |
| Field encryption | Protects from database access | No search or sort; key calls; code | A few very sensitive fields |
| Per-customer keys | Deletion by shredding, small blast radius | Many keys to manage and back up | Regulated or multi-tenant data |
| Dynamic secrets | Theft expires; clear attribution | Secrets service must be up | Larger fleets |
| Strict allow-list for fetches | SSRF mostly gone | Features that need any address | Integrations with known partners |

Security has a budget like everything else: developer time, latency, and friction for users and staff. Controls that are too painful get bypassed, and a bypassed control is worse than a modest one that is used, because people believe in it.

Not every system needs everything here. A public static site with no accounts needs TLS, a locked-down way to publish and updated software. Field encryption of public blog posts protects nothing. The threat model is how you decide, and "no further control" is a valid written answer.

## In real systems

- **AWS KMS** keeps KEKs inside the service and rotates their material while old ciphertexts stay readable; [data keys are not rotated with them](https://docs.aws.amazon.com/kms/latest/developerguide/rotate-keys.html).
- **Google Cloud** [encrypts stored customer content by default](https://docs.cloud.google.com/docs/security/encryption/default-encryption), with data split into chunks that each have their own data key. This is envelope encryption at very large scale. It answers the stolen-disk threat, not a stolen login to your account.
- **Amazon S3** has [encrypted all new uploads by default since January 2023](https://docs.aws.amazon.com/AmazonS3/latest/userguide/default-encryption-faq.html). A bucket made public is still public: S3 decrypts for whoever is allowed to read.
- **Google's BeyondCorp** moved access control [from the network perimeter to individual users](https://cloud.google.com/beyondcorp), so that employees can work from untrusted networks without a VPN. It is zero trust applied to staff access.
- **Kubernetes** recommends AES-GCM for Secret encryption [only with automated key rotation](https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/), because its random nonces require a new key every 200,000 writes. The nonce limit from above shows up as an operations rule.

## Common mistakes

**"It is encrypted at rest, so a leak is harmless."** The stolen login reads plain rows. Name the threat each layer stops.

**Calling base64, or a Kubernetes Secret, encryption.** Anyone who can read it can decode it.

**Hashing something you need to read again, or "decrypting" a hash.** Hashing is one way. Choose by whether the value must come back.

**Building SQL with string formatting "because this value is internal".** Stored data came from somewhere. A name saved safely yesterday can inject today when another query glues it in.

**Checking permission only in the page or at the gateway.** The service that holds the data must check that this user may see this object.

**Removing a committed secret and keeping it valid.** It is in the history and possibly in a copy. Revoke it.

**A rotation procedure that has never been run.** You discover during an emergency that a forgotten job holds the old password.

**Keys next to data.** A backup that contains both the ciphertext and the key is a plain backup with extra steps. The opposite mistake, a backup whose key was lost, is data lost.

**Debug logs with whole requests.** They often contain passwords and tokens, and are kept for months.

## Exercises

### 1. Which layer?

For each event, say which of disk, database-file and field encryption would protect customer addresses: (a) a drive is sold without wiping; (b) an injection flaw returns the customers table; (c) a nightly copy of the database files leaks from a bucket; (d) an attacker runs code inside the application server.

<details><summary>Solution</summary>

(a) All three. (b) Field encryption only: the query returns ciphertext. If the application decrypts whatever the injected query returns, even field encryption fails, because the attacker is using the application's own reading path. (c) Database-file and field encryption. Disk encryption does not help, because the files were copied through the running system, which sees them in plain form. (d) None reliably: the application can decrypt, so code inside it can too. Limit what it may decrypt, how fast, and record it.

</details>

### 2. Extend the injection program

In `inject.py`, give `search_safe` a text of `%`. Predict the result for Ana. Is it an injection? How would you stop it?

<details><summary>Solution</summary>

It returns both of Ana's orders, `[(101, 'mug'), (102, 'poster')]`. The parameter is still only data, so the command did not change and the owner filter holds. But `%` is a wildcard **inside the `LIKE` pattern**. Here it is harmless. In other places it can make a slow scan of a huge table. If users should search for the character itself, escape `%`, `_` and the escape character in the value, and add `ESCAPE` to the `LIKE`.

</details>

### 3. A rotation plan

A signing key is used by one service to sign download links that live for 1 hour, and by three services to verify them. Verifiers reread keys every 5 minutes. Write the order of steps and the minimum waiting times.

<details><summary>Solution</summary>

1. Add the new key to the verifiers' accepted set. Wait more than 5 minutes, until all three have reloaded.
2. Make the signer use the new key. Wait until the signer has certainly switched.
3. Wait at least 1 hour (the life of the last link signed with the old key), plus a margin for clock differences.
4. Remove the old key from the verifiers.

The minimum is a little over 1 hour and 5 minutes. Swapping steps 1 and 2 breaks new links for up to 5 minutes. Skipping step 3 breaks links already given to users. Put a key identifier in each link so a verifier knows which key to use.

</details>

### 4. Threat model a feature

The shop adds "share this photo album with a link, no login needed". Give one threat for at least four STRIDE letters and a control for each.

<details><summary>Solution</summary>

Possible answers. **Spoofing:** anyone holding the link is treated as the invited friend; accept it, say so in the interface, and let the owner revoke links. **Tampering:** the link allows deleting photos; make shared links read-only. **Repudiation:** nobody knows who viewed; log link use with time and address, and say so. **Information disclosure:** links are guessed or leak through logs; use a long random token, expire it, and keep it out of logs. **Denial of service:** a popular link costs much bandwidth; rate limit per link and serve through a cache. **Elevation:** the token is accepted by other endpoints; give it rights to that one album only.

</details>

### 5. Design challenge

A clinic system stores diagnoses. Doctors search patients by national identity number, and a patient may ask to be erased. Design the encryption and keys.

<details><summary>Solution</summary>

One DEK per patient, wrapped by a KMS key. Encrypt diagnoses and the identity number in the application, with the patient and field names as context. For search, store a blind index (HMAC with a key held separately from the data) of the identity number and index it; accept that it reveals duplicates, which a unique number should not have. To erase, delete the patient's wrapped key and rows, and give key-table backups a fixed short life so the shred becomes final. State what remains: audit records, any plain exports, and legal duties to keep some records, which may forbid erasure. Also keep the usual access checks: encryption does not decide which doctor may see which patient.

</details>

## Check your understanding

```quiz
? A team says customer data is safe from a stolen database password because the database volume is encrypted. What is right?
% Scenario
- They are right, since the data on disk is ciphertext :: The database decrypts what it reads for any valid login.
+ The login still reads plain rows :: Yes. Volume encryption protects the drive, not access through the running system.
- They are right only if the key is in a KMS :: Where the key lives does not change what a logged-in client sees.
- It depends on using TLS to the database :: TLS protects the connection and happily carries plain rows to the thief.
@ encryption at rest

? Which change stops `' OR 1=1 --` in a search box from returning every row?
% Debugging
- Encrypting the table's columns :: The query structure is still changed by the input.
+ Passing the text as a query parameter :: Yes. The command is fixed before the value arrives.
- Limiting the box to 20 characters in the browser :: The attacker sends requests without the browser, and short payloads exist.
- Serving the page over HTTPS :: HTTPS delivers the attack string intact.
@ injection

? An API uses parameterised queries everywhere. A user reads another user's invoice by changing the ID. What is missing?
% Scenario
- Prepared statements for this query too :: It already uses them; the ID is handled correctly as data.
- Longer random IDs, which fix the flaw :: They make guessing harder but a leaked ID still works.
+ A server-side check that the invoice belongs to the caller :: Yes. This is broken access control.
- A Content Security Policy :: CSP limits which scripts a page runs, not which records an API returns.
@ broken access control

? A service fetches image URLs that users supply. Which defence is weakest on its own?
% Design
- A network rule that blocks the fetcher from internal hosts :: This holds even when the code's check has a bug.
- Connecting only to the validated, resolved address :: This closes the DNS rebinding gap.
+ Rejecting URLs that contain the text "169.254" :: Yes. A hostname can resolve to that address, a redirect can lead there, and other internal targets remain.
- Giving the fetcher a role with no extra cloud rights :: This limits what stolen credentials can do.
@ SSRF

? You rotate the master key in a KMS with envelope encryption. A week earlier, one data key was copied by an attacker along with its ciphertext. What does the rotation achieve for that data?
% Scenario
+ Nothing: the attacker already holds what decrypts it :: Yes. New data keys protect future writes, and copied data stays copied.
- The stolen data key stops working :: A data key decrypts its ciphertext without the KMS.
- The data is re-encrypted with a new data key :: Rotating a master key does not touch data keys or data.
- The attacker's copy expires with the old master key :: A copy held outside your system cannot be expired.
@ key rotation

? Why does field encryption with a random nonce break `WHERE email = ?`?
= Each encryption of the same value uses a new nonce and gives different bytes, so the stored ciphertext never equals a freshly encrypted search value, and an index on it is useless. A blind index (a keyed HMAC of the value) restores exact matching, at the cost of revealing which rows are equal.
! Compare two encryptions of one value.
@ field encryption

? A password was committed to a repository and removed in the next commit. What must happen?
% Scenario
- Nothing more, if the repository is private :: Everyone with access, and every clone, still has it in history.
- Rewrite history, and keep the password :: Copies may already exist outside your control.
+ Replace the password and revoke the old one :: Yes. Only that makes the leaked value useless.
- Encrypt the repository :: Anyone who can check it out still reads the history.
@ secrets management

? During rotation, when is it safe to remove the old database password?
% Design
- As soon as the new one is in the secrets store :: Running instances still hold the old one.
- As soon as the database accepts the new one :: Accepting both is the start of the overlap, not the end.
+ Once no client still uses the old one :: Yes. Verify it, rather than assuming a reload time.
- After one instance has connected with the new one :: The others may not have reloaded yet.
@ rotation

? Two copies of a service encrypt with the same AES-GCM key, and each counts its nonce from zero. What is the problem?
% Debugging
- The counters make nonces predictable, which GCM forbids :: A nonce need not be unpredictable. It must be unique per key.
+ The same key and nonce pairs are used twice :: Yes. This can destroy both secrecy and integrity.
- Counters reach the 2^32 limit twice as fast :: The pressing fault is the repeat, which happens on the first message.
- Each copy cannot decrypt the other's messages :: The nonce is stored with the ciphertext, so either can.
@ nonces

? A secrets manager keeps its data in a database whose password is in that secrets manager. Why does this matter, and what do you do?
= After a full stop, neither can start: the database needs a password that only the manager can give, and the manager needs the database. Keep the few credentials needed to start the chain outside it (protected offline break-glass copies), test using them, and alert when they are used.
@ first secret
```

## Summary

- Security answers what is protected, from whom, and which control stops it. The **CIA triad** names the goals; **assets, threats, vulnerabilities and risk** let you rank work.
- **Threat modelling** asks four questions, using a data flow diagram with **trust boundaries** and **STRIDE** as a prompt.
- **Least privilege, defence in depth, secure defaults and zero trust** limit the damage when a control fails.
- **Injection** and **XSS** mix data with commands. **Broken access control** forgets to ask whether this user may touch this object. **SSRF** borrows your server's network position.
- Each encryption layer protects only against what sits below it. **Field encryption** is the strong one and costs search.
- **Envelope encryption** with a **KMS** makes rotation cheap and allows **crypto-shredding**, if every copy of the key can be destroyed.
- Secrets belong in a manager, expire where possible, rotate by **add, spread, remove**, and need an answer for the **first secret**.

Several threats in the print shop ended with "the login design takes care of it". How does a server know who is asking, how does it store passwords so that a leaked table is not a disaster, and how does it decide what that person may do? That is [authentication and authorization](https://sanoy24.github.io/system-design-academy-site/auth/index.md).

## Mastery checklist

```checklist
I can draw a data flow diagram with trust boundaries and apply STRIDE to it.
I can rank threats by likelihood and impact and choose reduce, remove, transfer or accept.
I can repair SQL injection, including column names, and explain why it does not fix access control.
I can list the defences against SSRF and explain what IMDSv2 changes.
I can say what disk, database and field encryption each do not stop.
I can explain envelope encryption, what rotating the master key does not do, and when shredding fails.
I can plan a secret rotation with no failed requests and explain the first-secret problem.
```
