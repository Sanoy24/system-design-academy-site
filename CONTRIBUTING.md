# Contributing

Thank you for helping. The most useful thing you can send is a correction: a wrong fact, an example that does not run, an unclear explanation, or a simulation that behaves incorrectly.

## Open an issue

[Choose a form](https://github.com/Sanoy24/system-design-academy-site/issues/new/choose) and give:

- the chapter and the section, or the address of the page;
- what it says, and what you think is right;
- for a technical fact, a source: an RFC, official documentation or a paper.

## Send a pull request

Send changes to `main`. Never change `gh-pages`: it is generated.

| To change | Edit |
|---|---|
| A chapter | `chapters/<name>.md`, where the name is the last part of the page address |
| A lab | `labs/<name>/` |
| A simulation | `viz/<name>.js` |

Releases are made from a separate working copy and replace the files here. An accepted pull request is therefore applied by hand and closed, not merged with the button. Keep it small, and open an issue first for anything larger than a fix.

## Try your change

Run `python -m http.server 8000` in the repository, open http://localhost:8000 and go to your page from the chapter list. On `main`, only the home page can be opened or reloaded directly.

For a lab, run its tests as its `README.md` describes. They must pass on `solution/`.

## Style

- Plain words and short sentences. Define a term when it first appears.
- Every number, limit or default needs a source or a calculation.
- Example programs must run as printed.

By sending a change, you agree that it is published under the licences in the [README](README.md#licence).
