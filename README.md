# AI Code Review Bot

> GitHub Action that automatically reviews Pull Requests using Groq AI — get instant feedback on every PR.

## How It Works

1. **PR opened** — a contributor opens or updates a Pull Request
2. **Diff fetched** — the bot retrieves the full diff via the GitHub API
3. **Groq analyzes** — each changed file is sent to `llama-3.3-70b-versatile` for structured analysis
4. **Review posted** — a formatted review comment appears directly on the PR with scores, issues, and suggestions

## Setup

### 1. Copy the workflow file

Copy `.github/workflows/code-review.yml` into your repository at the same path.

### 2. Copy the source files

Copy `src/review.js` and `package.json` into the root of your repository.

### 3. Add your Groq API key

1. Go to your repository on GitHub
2. Navigate to **Settings → Secrets and variables → Actions**
3. Click **New repository secret**
4. Name: `GROQ_API_KEY`, Value: your key from [console.groq.com](https://console.groq.com)

> `GITHUB_TOKEN` is provided automatically by GitHub Actions — no setup needed.

### 4. Open a PR

Push a branch and open a Pull Request. The bot will run automatically and post its review within a minute or two.

## What It Reviews

| Category | Examples |
|----------|---------|
| **Bugs** | Off-by-one errors, null dereferences, logic mistakes |
| **Security** | Injection risks, hardcoded secrets, unsafe deserialization |
| **Performance** | Inefficient loops, unnecessary allocations, N+1 queries |
| **Code Style** | Naming conventions, dead code, duplication |
| **Best Practices** | Error handling, test coverage hints, API misuse |

Each file gets a **score out of 10** and a list of issues categorized as:
- 🔴 **Critical** — must fix before merging
- 🟡 **Warning** — should address
- 💡 **Suggestion** — optional improvement

## Configuration

The following limits are applied automatically:

| Setting | Value |
|---------|-------|
| Max files reviewed per PR | 10 |
| Max diff lines per file | 200 |
| Max total diff lines | 2 000 |

**Filtered out automatically:**
- `package-lock.json`, `*.lock`
- Minified files (`*.min.js`, `*.min.css`)
- Build artifacts (`dist/`, `build/`, `node_modules/`)

**Supported languages:** JavaScript, TypeScript, Python, Go, Java, Ruby, PHP, Rust, C/C++, C#, Swift, Kotlin

## Tech Stack

- **Runtime:** Node.js 20
- **CI:** GitHub Actions
- **AI:** [Groq API](https://groq.com) — `llama-3.3-70b-versatile`
- **GitHub client:** [@octokit/rest](https://github.com/octokit/rest.js)
- **HTTP:** [node-fetch](https://github.com/node-fetch/node-fetch)

## License

MIT
