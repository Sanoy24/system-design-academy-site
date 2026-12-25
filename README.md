# System Design Academy

An interactive course that takes a developer from the basics to advanced distributed systems. Free, with no account and nothing to install.

**[Open the course](https://sanoy24.github.io/system-design-academy-site/)**

[![The home page: a live simulation of visitors, a load balancer, servers, a cache and a database](images/home.png)](https://sanoy24.github.io/system-design-academy-site/)

## What is inside

- **Chapters that explain the mechanism.** Each one starts from a question, builds up from an everyday comparison, and goes down to how the thing works inside, with numbers and sources.
- **Simulations you can break.** Stop a server, lose a reply or let a cache expire, then step through what happens.
- **Programs you can run.** Short Python examples that use only the standard library.
- **Labs.** Build a real component on your own computer, one tested step at a time, starting with a load balancer.
- **Practice.** Exercises with hidden solutions, a quiz that explains every answer, and a checklist for each chapter.
- **A map of the course.** It shows which chapters build on which, and marks your weak topics from your quiz results.

[![A simulation of adding servers behind a load balancer](images/simulation.png)](https://sanoy24.github.io/system-design-academy-site/#/scalability)

## Progress

The course is being written in order. Unwritten chapters show an outline of what they will cover.

**46 of 113 chapters are written.**

| Part | Chapters written |
|---|---|
| 1. Foundations of System Design | 7 of 7 |
| 2. Networking and Communication | 10 of 10 |
| 3. Data Storage and Databases | 12 of 12 |
| 4. Caching Systems | 7 of 7 |
| 5. Distributed Systems Fundamentals | 8 of 8 |
| 6. Messaging and Event-Driven Architecture | 2 of 8 |
| 7. Architecture and Service Design | 0 of 8 |
| 8. Scalability and High-Performance Systems | 0 of 7 |
| 9. Reliability, Security and Observability | 0 of 9 |
| 10. Advanced Distributed Systems | 0 of 9 |
| 11. Real-World System Design | 0 of 16 |
| 12. System Design Interview Mastery | 0 of 6 |
| 13. Mastery and Final Projects | 0 of 6 |

## Your data

Your progress is saved in your own browser and is not sent anywhere. You can export it to a file and import it in another browser.

## Run it on your computer

The site is plain HTML, CSS and JavaScript modules, with no framework and no build step.

```
git clone https://github.com/Sanoy24/system-design-academy-site.git
cd system-design-academy-site
python -m http.server 8000
```

Then open http://localhost:8000. Any static file server works. Opening `index.html` directly does not, because browsers block modules on `file://`.

| Path | Holds |
|---|---|
| `index.html`, `app/` | The application |
| `curriculum/` | The list of chapters and what each one builds on |
| `chapters/` | The chapters, in Markdown |
| `viz/` | The simulations |
| `labs/` | The labs: instructions, starter code, tests and solutions |
| `vendor/` | Third-party libraries and fonts |

## Found a mistake?

Please [open an issue](https://github.com/Sanoy24/system-design-academy-site/issues/new/choose). Corrections to technical facts are especially welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

- **Code:** the application, the simulations, the lab programs and the example programs in the chapters are under the [MIT licence](LICENSE).
- **Course content:** the text and diagrams of the chapters, quizzes and lab instructions, and the images, are under [CC BY-NC-SA 4.0](LICENSE-CONTENT). You may share and adapt them with credit and a link to the course, not for commercial purposes, and under the same licence.
- The files in `vendor/` keep their own licences.

## Third-party software

The course uses [marked](https://github.com/markedjs/marked), [mermaid](https://github.com/mermaid-js/mermaid) and [highlight.js](https://github.com/highlightjs/highlight.js), and the fonts Literata, IBM Plex Sans and IBM Plex Mono. Their licences are in [`vendor/`](vendor).
