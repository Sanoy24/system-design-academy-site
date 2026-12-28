<div align="center">

<a href="https://sanoy24.github.io/system-design-academy-site/"><img src="images/icon.png" width="88" alt="System Design Academy logo"></a>

# System Design Academy

**A free, interactive system design course, from one server to distributed systems.**<br>
Simulations you can break, programs you can run, labs you build yourself.

[![Chapters](https://img.shields.io/badge/chapters-95%20of%20113-f0b34a)](#chapters)
[![Code: MIT](https://img.shields.io/badge/code-MIT-6fc59d)](LICENSE)
[![Text: CC BY-NC-SA 4.0](https://img.shields.io/badge/text-CC%20BY--NC--SA%204.0-6fc59d)](LICENSE-CONTENT)
[![Corrections welcome](https://img.shields.io/badge/corrections-welcome-8fc6ea)](CONTRIBUTING.md)

**[Start the course](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/)** · [See the map](https://sanoy24.github.io/system-design-academy-site/map/) · [Practise a design](https://sanoy24.github.io/system-design-academy-site/design/) · [Report a mistake](https://github.com/Sanoy24/system-design-academy-site/issues/new/choose)

[![The home page: visitors, a load balancer, servers, a cache and a database, with requests moving between them](images/home.png)](https://sanoy24.github.io/system-design-academy-site/)

</div>

## Why this course

Most system design material shows finished diagrams. This course shows how each part works inside, and what happens when it fails. You stop a server, lose a reply or let a cache expire, and step through the result.

There is no account, nothing to install and nothing to pay.

## What is inside

| | |
|---|---|
| **Chapters** | Each starts from a question and goes down to the mechanism, with worked numbers and linked sources |
| **Simulations** | Step through consensus, replication, caching, retries and more, and break them on purpose |
| **Programs** | Short Python examples to run yourself, most of them with only the standard library |
| **Labs** | Build a load balancer, a cache, a message queue or a rate limiter, one tested step at a time |
| **Full designs** | Complete designs that grow from one server, each with a map you can explore |
| **Design workspace** | Draw your own design, stop a component, and see what goes down with it |
| **Quizzes** | Every answer is explained, and your weak topics are listed for revision |

<table>
<tr>
<td width="50%"><a href="https://sanoy24.github.io/system-design-academy-site/scalability/"><img src="images/simulation.png" alt="A simulation of adding servers behind a load balancer"></a></td>
<td width="50%"><a href="https://sanoy24.github.io/system-design-academy-site/map/"><img src="images/map.png" alt="The map of the course, with the route to the Kafka chapter lit"></a></td>
</tr>
<tr>
<td align="center">Change the servers and the load, and find the limit</td>
<td align="center">Choose a topic, and see the route to it</td>
</tr>
</table>

## Where to start

- **New to system design:** begin with [What Is System Design?](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/) and go in order.
- **You know the basics:** choose a topic on the [map](https://sanoy24.github.io/system-design-academy-site/map/), and it shows what to read first.
- **Preparing for an interview:** read [estimation](https://sanoy24.github.io/system-design-academy-site/estimation/), then try the [URL shortener](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/) yourself before you open our design.

## Chapters

**95 of 113 chapters are written.** The rest open an outline of what they will cover.

<details open>
<summary><b>1. Foundations of System Design</b> (7 of 7)</summary>

- [What Is System Design?](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/)
- [Inside a Server: CPU, Memory, Disk and Threads](https://sanoy24.github.io/system-design-academy-site/inside-a-server/)
- [Requirements and Constraints](https://sanoy24.github.io/system-design-academy-site/requirements/)
- [Latency, Throughput and Concurrency](https://sanoy24.github.io/system-design-academy-site/latency-throughput/)
- [Scalability: Up and Out](https://sanoy24.github.io/system-design-academy-site/scalability/)
- [Availability, Reliability and Fault Tolerance](https://sanoy24.github.io/system-design-academy-site/reliability-basics/)
- [Architectural Trade-offs: Monolithic or Distributed](https://sanoy24.github.io/system-design-academy-site/trade-offs/)

</details>

<details>
<summary><b>2. Networking and Communication</b> (10 of 10)</summary>

- [Networks, IP Addresses and Ports](https://sanoy24.github.io/system-design-academy-site/network-basics/)
- [TCP and UDP](https://sanoy24.github.io/system-design-academy-site/tcp-udp/)
- [DNS and Domain Resolution](https://sanoy24.github.io/system-design-academy-site/dns/)
- [HTTP: The Request Lifecycle](https://sanoy24.github.io/system-design-academy-site/http/)
- [TLS and Certificates](https://sanoy24.github.io/system-design-academy-site/tls/)
- [Connection Pooling, Timeouts and Retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/)
- [Designing REST APIs](https://sanoy24.github.io/system-design-academy-site/rest-apis/)
- [gRPC, RPC and GraphQL](https://sanoy24.github.io/system-design-academy-site/rpc-graphql/)
- [Real-Time Communication: Polling, SSE and WebSockets](https://sanoy24.github.io/system-design-academy-site/realtime/)
- [Reverse Proxies and Load Balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/)

</details>

<details>
<summary><b>3. Data Storage and Databases</b> (12 of 12)</summary>

- [Relational Databases and SQL](https://sanoy24.github.io/system-design-academy-site/relational-sql/)
- [Storage Engines: Pages, Logs and Trees](https://sanoy24.github.io/system-design-academy-site/storage-engines/)
- [Database Indexing](https://sanoy24.github.io/system-design-academy-site/indexing/)
- [Query Execution and Optimization](https://sanoy24.github.io/system-design-academy-site/query-optimization/)
- [Transactions and ACID](https://sanoy24.github.io/system-design-academy-site/transactions/)
- [Isolation Levels, Locking and MVCC](https://sanoy24.github.io/system-design-academy-site/isolation-locking/)
- [Database Replication](https://sanoy24.github.io/system-design-academy-site/replication/)
- [Partitioning and Sharding](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/)
- [Consistent Hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/)
- [NoSQL, Key-Value and Document Stores](https://sanoy24.github.io/system-design-academy-site/key-value-document/)
- [Wide-Column, Graph and Time-Series Databases](https://sanoy24.github.io/system-design-academy-site/specialized-databases/)
- [Choosing the Right Database](https://sanoy24.github.io/system-design-academy-site/choosing-a-database/)

</details>

<details>
<summary><b>4. Caching Systems</b> (7 of 7)</summary>

- [Why Caching Works](https://sanoy24.github.io/system-design-academy-site/caching-basics/)
- [Expiration and Eviction](https://sanoy24.github.io/system-design-academy-site/eviction/)
- [Redis Fundamentals](https://sanoy24.github.io/system-design-academy-site/redis/)
- [Caching Patterns](https://sanoy24.github.io/system-design-academy-site/caching-patterns/)
- [Cache Invalidation and Consistency](https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/)
- [Distributed Caching and Its Failure Modes](https://sanoy24.github.io/system-design-academy-site/distributed-caching/)
- [CDNs and Multi-Layer Caching](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/)

</details>

<details>
<summary><b>5. Distributed Systems Fundamentals</b> (8 of 8)</summary>

- [What Makes a System Distributed?](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/)
- [Consistency Models](https://sanoy24.github.io/system-design-academy-site/consistency-models/)
- [CAP and PACELC Without the Myths](https://sanoy24.github.io/system-design-academy-site/cap-pacelc/)
- [Quorums and Leaderless Replication](https://sanoy24.github.io/system-design-academy-site/quorums/)
- [Time, Clocks and Ordering](https://sanoy24.github.io/system-design-academy-site/time-clocks/)
- [Consensus, Leader Election and Raft](https://sanoy24.github.io/system-design-academy-site/consensus-raft/)
- [Distributed Coordination and Locks](https://sanoy24.github.io/system-design-academy-site/coordination-locks/)
- [Delivery Guarantees and Idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/)

</details>

<details>
<summary><b>6. Messaging and Event-Driven Architecture</b> (8 of 8)</summary>

- [Synchronous and Asynchronous Communication](https://sanoy24.github.io/system-design-academy-site/async-communication/)
- [Message Queues and RabbitMQ](https://sanoy24.github.io/system-design-academy-site/message-queues/)
- [Event Streaming and Apache Kafka](https://sanoy24.github.io/system-design-academy-site/kafka/)
- [Message Ordering and Delivery in Practice](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/)
- [Retries, Dead Letters and Backpressure](https://sanoy24.github.io/system-design-academy-site/failure-handling/)
- [Event-Driven Architecture](https://sanoy24.github.io/system-design-academy-site/event-driven/)
- [Event Sourcing and CQRS](https://sanoy24.github.io/system-design-academy-site/event-sourcing-cqrs/)
- [Outbox, Sagas and Distributed Transactions](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/)

</details>

<details>
<summary><b>7. Architecture and Service Design</b> (8 of 8)</summary>

- [Monoliths and Modular Monoliths](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/)
- [Hexagonal and Clean Architecture](https://sanoy24.github.io/system-design-academy-site/hexagonal-clean/)
- [Domain-Driven Design and Boundaries](https://sanoy24.github.io/system-design-academy-site/ddd/)
- [Microservices and When Not to Use Them](https://sanoy24.github.io/system-design-academy-site/microservices/)
- [Service Discovery and Communication](https://sanoy24.github.io/system-design-academy-site/service-communication/)
- [API Gateways and Backend-for-Frontend](https://sanoy24.github.io/system-design-academy-site/api-gateways/)
- [Data Ownership Across Services](https://sanoy24.github.io/system-design-academy-site/service-data/)
- [Migrating with the Strangler Pattern](https://sanoy24.github.io/system-design-academy-site/strangler/)

</details>

<details>
<summary><b>8. Scalability and High-Performance Systems</b> (7 of 7)</summary>

- [Traffic Estimation and Capacity Planning](https://sanoy24.github.io/system-design-academy-site/estimation/)
- [Stateless Services and Load Distribution](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/)
- [Hot Partitions and Hot Keys](https://sanoy24.github.io/system-design-academy-site/hot-spots/)
- [Rate Limiting Algorithms](https://sanoy24.github.io/system-design-academy-site/rate-limiting/)
- [Asynchronous Processing and Overload](https://sanoy24.github.io/system-design-academy-site/async-overload/)
- [Finding and Fixing Database Bottlenecks](https://sanoy24.github.io/system-design-academy-site/database-scaling/)
- [Geographic Distribution and Multi-Region](https://sanoy24.github.io/system-design-academy-site/multi-region/)

</details>

<details>
<summary><b>9. Reliability, Security and Observability</b> (9 of 9)</summary>

- [High Availability, Failover and Health Checks](https://sanoy24.github.io/system-design-academy-site/high-availability/)
- [Disaster Recovery](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/)
- [Circuit Breakers, Bulkheads and Degradation](https://sanoy24.github.io/system-design-academy-site/containing-failure/)
- [Metrics, Logs and Traces](https://sanoy24.github.io/system-design-academy-site/observability/)
- [SLOs and Incident Management](https://sanoy24.github.io/system-design-academy-site/slos-incidents/)
- [Shipping Safely: Containers and Deployments](https://sanoy24.github.io/system-design-academy-site/safe-delivery/)
- [Security Fundamentals and Encryption](https://sanoy24.github.io/system-design-academy-site/security-basics/)
- [Authentication, Authorization, OAuth and JWT](https://sanoy24.github.io/system-design-academy-site/auth/)
- [Abuse Prevention and DDoS](https://sanoy24.github.io/system-design-academy-site/abuse-ddos/)

</details>

<details>
<summary><b>10. Advanced Distributed Systems</b> (9 of 9)</summary>

- [Raft in Depth and Paxos](https://sanoy24.github.io/system-design-academy-site/raft-paxos/)
- [Two-Phase and Three-Phase Commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/)
- [Distributed Databases and Distributed SQL](https://sanoy24.github.io/system-design-academy-site/distributed-sql/)
- [Multi-Region Replication, Conflicts and CRDTs](https://sanoy24.github.io/system-design-academy-site/conflicts-crdts/)
- [Data Consistency Across Services](https://sanoy24.github.io/system-design-academy-site/cross-service-consistency/)
- [Distributed Schedulers and Workflows](https://sanoy24.github.io/system-design-academy-site/schedulers-workflows/)
- [Search Infrastructure and Indexing](https://sanoy24.github.io/system-design-academy-site/search/)
- [Object Storage and Large-Scale Storage](https://sanoy24.github.io/system-design-academy-site/object-storage/)
- [Data Pipelines and Stream Processing](https://sanoy24.github.io/system-design-academy-site/stream-processing/)

</details>

<details>
<summary><b>11. Real-World System Design</b> (10 of 16)</summary>

- [Design: URL Shortener](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/)
- [Design: Pastebin](https://sanoy24.github.io/system-design-academy-site/design-pastebin/)
- [Design: Rate Limiter Service](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/)
- [Design: Notification Service](https://sanoy24.github.io/system-design-academy-site/design-notifications/)
- [Design: File Storage and Sync](https://sanoy24.github.io/system-design-academy-site/design-file-storage/)
- [Design: Image Hosting Platform](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/)
- [Design: Chat, Then WhatsApp Scale](https://sanoy24.github.io/system-design-academy-site/design-messaging/)
- [Design: Social Feed, Then Twitter/X Scale](https://sanoy24.github.io/system-design-academy-site/design-social-feed/)
- [Design: Video Streaming, Then YouTube Scale](https://sanoy24.github.io/system-design-academy-site/design-video/)
- [Design: Ride Sharing, Then Uber Scale](https://sanoy24.github.io/system-design-academy-site/design-ride-sharing/)
- Design: E-commerce Platform *(not written yet)*
- Design: Payment Gateway *(not written yet)*
- Design: Food Delivery Platform *(not written yet)*
- Design: Search Engine *(not written yet)*
- Design: Real-Time Analytics Platform *(not written yet)*
- Design: Distributed Job Scheduler *(not written yet)*

</details>

<details>
<summary><b>12. System Design Interview Mastery</b> (0 of 6)</summary>

- Scoping an Ambiguous Problem *(not written yet)*
- Estimation, API and Data Model *(not written yet)*
- High-Level Architecture and Component Choices *(not written yet)*
- Bottlenecks, Failures and Trade-offs *(not written yet)*
- Communicating Under Pressure *(not written yet)*
- Mock Interviews and Advanced Challenges *(not written yet)*

</details>

<details>
<summary><b>13. Mastery and Final Projects</b> (0 of 6)</summary>

- Architecture and Scaling Challenges *(not written yet)*
- Failure Investigation *(not written yet)*
- Architecture Reviews *(not written yet)*
- Timed Design Interviews *(not written yet)*
- Final Production-Style Project *(not written yet)*
- Final Assessment and Readiness *(not written yet)*

</details>


## Run it on your computer

The site is plain HTML, CSS and JavaScript modules, with no framework. The `gh-pages` branch holds the complete site:

```sh
git clone --depth 1 --branch gh-pages https://github.com/Sanoy24/system-design-academy-site.git
cd system-design-academy-site
python -m http.server 8000
```

Then open http://localhost:8000. Opening `index.html` as a file does not work, because browsers block modules on `file://`.

## How the repository is laid out

| Path | Holds |
|---|---|
| [`chapters/`](chapters) | The chapters, in Markdown |
| [`labs/`](labs) | Instructions, starter code, tests and solutions |
| [`viz/`](viz) | The simulations, one file each |
| [`curriculum/`](curriculum) | The list of chapters and what each one builds on |
| [`app/`](app), `index.html` | The application |
| [`vendor/`](vendor) | Third-party libraries and fonts |

`main` holds the source, and `gh-pages` holds the site made from it, with one HTML page for each chapter.

## For AI assistants and scripts

[`llms.txt`](https://sanoy24.github.io/system-design-academy-site/llms.txt) lists every finished chapter with a description. Add `index.md` to a chapter or lab address to get it as Markdown, for example [`/dns/index.md`](https://sanoy24.github.io/system-design-academy-site/dns/index.md).

## Privacy

Your progress, answers and designs stay in your own browser and are not sent anywhere. You can export them to a file and import them in another browser.

The site counts visits with [GoatCounter](https://www.goatcounter.com/), without cookies: which page was opened, the site a visitor came from, the browser, screen width and country, and how often a chapter or quiz is finished or a lab downloaded. [`app/stats.js`](app/stats.js) holds everything that is sent. To opt out, untick "Count my visits" on the [Progress page](https://sanoy24.github.io/system-design-academy-site/progress/).

## Contributing

Corrections are the most useful contribution, above all to technical facts. [Open an issue](https://github.com/Sanoy24/system-design-academy-site/issues/new/choose), or read [CONTRIBUTING.md](CONTRIBUTING.md) first. Please follow the [code of conduct](CODE_OF_CONDUCT.md).

If the course helps you, a star helps other people find it.

## Licence

- **Code** (the application, simulations, labs and example programs): [MIT](LICENSE).
- **Course content** (chapters, quizzes, lab instructions and images): [CC BY-NC-SA 4.0](LICENSE-CONTENT). Share and adapt it with credit and a link, not for commercial purposes, and under the same licence.
- Files in [`vendor/`](vendor) keep their own licences.

To cite the course, use "Cite this repository" at the top of this page.

Built with [marked](https://github.com/markedjs/marked), [mermaid](https://github.com/mermaid-js/mermaid) and [highlight.js](https://github.com/highlightjs/highlight.js), and the fonts Literata, IBM Plex Sans and IBM Plex Mono.
